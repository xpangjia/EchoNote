import { lstatSync, mkdtempSync, readdirSync, renameSync, rmSync, statfsSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { downloadSource, type DownloadKind } from "../../shared/download";
import type { MediaItemDetail } from "../../shared/domain";
import { maxMediaBytes } from "../../shared/local-media";
import { parseMediaUrl } from "../../shared/url-parser";
import { directMediaHeaders, MediaResolveError, resolveMediaMetadata, runYtDlp } from "../adapters/platforms/resolver";
import type { EchoNoteStore } from "../db/store";
import { fetchMedia, storeMedia } from "./media-access";
import { fileInput, inspectMediaTrack, MediaImportError, runMediaTool } from "./local-media";

const types = {
  video: { ".mp4": "video/mp4", ".mov": "video/quicktime", ".mkv": "video/x-matroska", ".webm": "video/webm" },
  audio: {
    ".m4a": "audio/mp4", ".aac": "audio/aac", ".mp3": "audio/mpeg", ".wav": "audio/wav",
    ".webm": "audio/webm", ".flac": "audio/flac", ".ogg": "audio/ogg", ".opus": "audio/ogg",
  },
} satisfies Record<DownloadKind, Record<string, string>>;

export class DownloadError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 | 413 | 502 | 503 | 507 = 502) {
    super(message);
  }
}

function temporaryFile(path: string, dispose: () => void) {
  const reader = Bun.file(path).stream().getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await reader.read();
        if (!done) return controller.enqueue(value);
        controller.close();
        dispose();
      } catch (error) {
        controller.error(error);
        dispose();
      }
    },
    async cancel() {
      try {
        await reader.cancel();
      } finally {
        dispose();
      }
    },
  });
}

async function attachment(path: string, kind: DownloadKind, title: string, dispose?: () => void) {
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file?.isFile() || !file.size || file.nlink !== 1)
    throw new DownloadError("未找到可下载的文件。", 404);
  let ext = extname(path);
  if (kind === "audio" && ext === ".m4a") {
    const signature = await Bun.file(path).slice(0, 3).bytes();
    const mp3Frame = signature[0] === 0xff && ((signature[1] ?? 0) & 0xe6) === 0xe2;
    if (mp3Frame || new TextDecoder().decode(signature) === "ID3") ext = ".mp3";
  }
  const mime = (types[kind] as Record<string, string>)[ext];
  if (!mime) throw new DownloadError("未找到可下载的文件。", 404);
  const clean = title.replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, "_").trim() || "EchoNote";
  const filename = encodeURIComponent(Array.from(clean).slice(0, 60).join("")).replace(/'/g, "%27") + ext;
  return new Response(dispose ? temporaryFile(path, dispose) : Bun.file(path), {
    headers: {
      "Content-Type": mime,
      "Content-Length": String(file.size),
      "Content-Disposition": "attachment; filename*=UTF-8''" + filename,
      "Cache-Control": "no-store",
    },
  });
}

async function inspectTrack(path: string, kind: DownloadKind, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!Bun.which("ffprobe")) throw new DownloadError("请先安装 ffprobe 以检查下载的音视频。", 503);
  const track = await inspectMediaTrack(path, kind, signal);
  if (!track) {
    throw new DownloadError(kind === "video" ? "没有可用的视频画面，请尝试下载音频。" : "没有可用的音轨。", 404);
  }
  return track.container;
}

function canonicalPage(item: MediaItemDetail) {
  const parsed = parseMediaUrl(item.sourceUrl);
  if (!parsed.ok || parsed.value.platform !== item.platform || parsed.value.normalizedUrl !== item.sourceUrl)
    throw new DownloadError("原始链接无效，无法下载。", 400);
  return parsed.value.normalizedUrl;
}

async function fetchFile(
  item: MediaItemDetail,
  kind: DownloadKind,
  dir: string,
  browser: string,
  signal: AbortSignal
) {
  const { platform } = item;
  if (platform === "youtube" || platform === "bilibili") {
    const url = canonicalPage(item);
    const format = kind === "audio"
      ? ["-x", "--audio-format", "m4a"]
      : ["-f", "bv[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv+ba/b/bv", "--merge-output-format", "mp4", "--remux-video", "mp4"];
    await runYtDlp(platform, kind === "audio" ? "download" : "video", [
      "--no-playlist", "--no-progress", "--abort-on-unavailable-fragments", "--max-filesize", String(maxMediaBytes),
      "--match-filters", "!is_live", ...format, "-o", join(dir, "media.%(ext)s"),
    ], url, browser, signal);
  } else if (platform !== "local" && platform !== "local_media") {
    let source = item.audioUrl;
    if (!source && platform === "xiaoyuzhou") {
      source = (await resolveMediaMetadata(platform, canonicalPage(item), dir, undefined, signal)).audioUrl;
    }
    if (!source) throw new DownloadError("这条笔记没有可用的媒体。", 404);
    const response = await fetchMedia(platform, source, { signal, headers: directMediaHeaders(platform) });
    if (!response.ok) {
      await response.body?.cancel();
      throw new DownloadError("媒体暂不可用，链接可能已失效。请打开原始页面检查访问权限。");
    }
    if (Number(response.headers.get("content-length")) > maxMediaBytes) {
      await response.body?.cancel();
      throw new DownloadError("下载超出 512 MiB 限制。", 413);
    }
    const path = join(dir, "media.mp4");
    await storeMedia(response, path, maxMediaBytes);
    if (kind === "audio") {
      const type = await inspectTrack(path, "audio", signal);
      if (platform === "xiaoyuzhou" && (type === "mp3" || type === "mov")) {
        const audio = join(dir, "media" + (type === "mp3" ? ".mp3" : ".m4a"));
        renameSync(path, audio);
        return audio;
      }
      if (!Bun.which("ffmpeg")) throw new DownloadError("请先安装 FFmpeg 以提取音轨。", 503);
      await runMediaTool([
        "ffmpeg", ...fileInput, "-nostdin", "-i", path, "-map", "0:a:0", "-vn", "-c:a", "aac", "-b:a", "128k",
        join(dir, "media.m4a"),
      ], signal);
    }
  }
  const path = join(dir, kind === "video" ? "media.mp4" : "media.m4a");
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info?.isFile() || !info.size) throw new DownloadError("没有可下载的文件。请检查平台权限和文件大小。", 404);
  if (info.size > maxMediaBytes) throw new DownloadError("下载超出 512 MiB 限制。", 413);
  if ((await inspectTrack(path, kind, signal)) !== "mov") throw new DownloadError("下载格式与文件内容不符。");
  return path;
}

type Ticket = { id: string; kind: DownloadKind; path: string; dispose: () => void };
export class MediaDownloads {
  private tickets = new Map<string, Ticket>();
  private preparing = false;

  constructor(private store: EchoNoteStore) {}

  async prepare(item: MediaItemDetail, kind: DownloadKind, browser: string, request: AbortSignal) {
    const base = "/api/items/" + item.id + "/download/" + kind;
    const source = downloadSource(item, kind);
    if (!source) throw new DownloadError("这条笔记没有可下载的资源。", 404);
    if (source === "audio-copy" || source === "video-copy") return base;
    if (this.preparing || this.tickets.size) throw new DownloadError("另一个下载正在准备，请稍后再试。", 409);
    const { bavail, bsize } = statfsSync(tmpdir());
    if (bavail * bsize < maxMediaBytes * 2) throw new DownloadError("临时磁盘空间不足，请至少留出 1 GiB。", 507);
    const dir = mkdtempSync(join(tmpdir(), "echonote-download-"));
    const controller = new AbortController();
    const signal = AbortSignal.any([request, AbortSignal.timeout(225_000), controller.signal]);
    const monitor = setInterval(() => {
      let bytes = 0;
      for (const name of readdirSync(dir)) {
        const size = lstatSync(join(dir, name), { throwIfNoEntry: false })?.size || 0;
        bytes += size;
        if (size > maxMediaBytes || bytes > 2 * maxMediaBytes) controller.abort();
      }
    }, 500);
    const clear = () => rmSync(dir, { force: true, recursive: true });
    this.preparing = true;
    try {
      const path = await fetchFile(item, kind, dir, browser, signal);
      signal.throwIfAborted();
      const key = crypto.randomUUID();
      const timer = setTimeout(() => { this.tickets.delete(key); clear(); }, 60_000);
      timer.unref();
      const dispose = () => { clearTimeout(timer); clear(); };
      this.tickets.set(key, { id: item.id, kind, path, dispose });
      return base + "?ticket=" + key;
    } catch (error) {
      clear();
      if (controller.signal.aborted) throw new DownloadError("下载超出 512 MiB 限制。", 413);
      if (signal.aborted) throw new DownloadError("下载已取消或超时，请稍后重试。");
      if (error instanceof DownloadError) throw error;
      if (error instanceof MediaResolveError) throw new DownloadError(error.message);
      if (error instanceof MediaImportError) throw new DownloadError("平台未提供可读取的音视频。请检查资源权限。");
      throw new DownloadError("未能下载，请检查网络、平台授权与 512 MiB 文件上限。");
    } finally {
      clearInterval(monitor);
      this.preparing = false;
    }
  }

  async take(item: MediaItemDetail, kind: DownloadKind, key?: string) {
    if (!key) {
      const path = kind === "audio" ? item.localAudioPath : this.store.localVideo(item.id)?.path;
      if (!path) throw new DownloadError("本机没有此文件。", 404);
      return attachment(path, kind, item.title);
    }
    const ticket = this.tickets.get(key);
    if (!ticket || ticket.id !== item.id || ticket.kind !== kind) throw new DownloadError("下载已过期。", 404);
    this.tickets.delete(key);
    try {
      return await attachment(ticket.path, kind, item.title, ticket.dispose);
    } catch (error) {
      ticket.dispose();
      throw error;
    }
  }
}
