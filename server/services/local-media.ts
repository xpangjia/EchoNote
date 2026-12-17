import { mkdtempSync, rmSync, statfsSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import {
  maxMediaBytes,
  maxMediaSeconds,
  mediaContainers,
  mediaExtensions,
  mediaLimits,
  videoExtensions,
} from "../../shared/local-media";
import type { MediaItemDetail } from "../../shared/domain";

export class MediaImportError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: 400 | 409 | 413 | 503 | 507 = 400
  ) {
    super(message);
  }
}

function noSpace() {
  return new MediaImportError("NO_SPACE", "本机空间不足。请腾出文件大小外至少 512 MiB 的可用空间。", 507);
}

function tooLarge() {
  return new MediaImportError("FILE_TOO_LARGE", "请选择较小的音视频文件，" + mediaLimits + "。", 413);
}

function invalidMedia() {
  return new MediaImportError(
    "INVALID_MEDIA",
    "音视频损坏、格式不符或缺少可读取的音轨。请换用完整的音视频文件。"
  );
}

// Budget for a six-hour 64 kbit/s AAC track, a temporary ASR slice and disk headroom.
const reserveBytes = 512 * 1024 * 1024;
function diskAvailable(dir: string) {
  const { bavail, bsize } = statfsSync(dir);
  return bavail * bsize;
}

async function receiveMedia(request: Request, dir: string, available = diskAvailable) {
  const declared = request.headers.get("content-length");
  const size = Number(declared);
  if (size > maxMediaBytes) throw tooLarge();
  if (!request.body || (declared !== null && (!Number.isSafeInteger(size) || size <= 0)))
    throw invalidMedia();
  if (available(dir) < reserveBytes + size) throw noSpace();
  const path = join(dir, "source");
  const file = Bun.file(path).writer({ highWaterMark: 512 * 1024 });
  let written = 0;
  let nextSpaceCheck = 0;
  const reader = request.body.getReader();
  const cancel = () => void reader.cancel().catch(() => {});
  request.signal.addEventListener("abort", cancel, { once: true });
  try {
    while (true) {
      request.signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if (written + value.byteLength > maxMediaBytes) throw tooLarge();
      let offset = 0;
      while (offset < value.byteLength) {
        request.signal.throwIfAborted();
        const chunk = value.subarray(offset, offset + 1024 * 1024);
        if (written >= nextSpaceCheck) {
          if (available(dir) < reserveBytes + chunk.byteLength) throw noSpace();
          nextSpaceCheck = written + 8 * 1024 * 1024;
        }
        file.write(chunk);
        written += chunk.byteLength;
        offset += chunk.byteLength;
      }
    }
    request.signal.throwIfAborted();
    if (!written || (declared !== null && written !== size)) throw invalidMedia();
  } catch (err) {
    cancel();
    throw err;
  } finally {
    request.signal.removeEventListener("abort", cancel);
    await file.end();
  }
  if (statSync(path).size !== written) throw noSpace();
  return path;
}

// Demux only simple file containers, never playlists, network protocols or attached cover art.
export const fileInput = [
  "-v",
  "error",
  "-protocol_whitelist",
  "file",
  "-format_whitelist",
  Array.from(new Set(Object.values(mediaContainers))).join(","),
];

export async function runMediaTool(cmd: string[], signal: AbortSignal) {
  signal.throwIfAborted();
  const proc = Bun.spawn(cmd, { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  const abort = () => proc.kill("SIGKILL");
  signal.addEventListener("abort", abort, { once: true });
  try {
    const [code, out] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
    signal.throwIfAborted();
    if (code !== 0) throw invalidMedia();
    return out;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export async function inspectMediaTrack(path: string, kind: "audio" | "video", signal: AbortSignal) {
  const result = await runMediaTool(
    [
      "ffprobe",
      ...fileInput,
      "-select_streams",
      kind === "audio" ? "a:0" : "V:0",
      "-show_entries",
      "stream=codec_type,duration:format=format_name,duration",
      "-of",
      "json",
      path,
    ],
    signal
  );
  const { streams, format } = JSON.parse(result);
  const stream = streams?.[0];
  if (stream?.codec_type !== kind || typeof format?.format_name !== "string") return null;
  return {
    container: format.format_name.split(",")[0] as string,
    duration: Number(stream.duration ?? format.duration),
    mediaDuration: Number(format.duration),
  };
}

async function probe(path: string, ext: string, signal: AbortSignal) {
  const track = await inspectMediaTrack(path, "audio", signal);
  if (!track || track.container !== mediaContainers[ext]) throw invalidMedia();
  const { duration } = track;
  if (!Number.isFinite(duration) || duration <= 0) throw invalidMedia();
  if (duration > maxMediaSeconds || track.mediaDuration > maxMediaSeconds) {
    throw new MediaImportError("MEDIA_TOO_LONG", "媒体过长，请先裁剪至 6 小时以内。", 413);
  }
  return duration;
}

type CommitMedia = (
  title: string, track: string, durationSec: number, video?: { path: string; ext: string }
) => MediaItemDetail;

export async function importLocalMedia(
  request: Request,
  name: string,
  root: string,
  commit: CommitMedia,
  available = diskAvailable
) {
  const ext = extname(name).toLowerCase();
  const title = name.slice(0, -ext.length).trim();
  if (!title || title.length > 240 || /[/\\\x00-\x1f\x7f]/.test(name) || !mediaExtensions.includes(ext)) {
    throw new MediaImportError("INVALID_FILENAME", "请选择受支持的本地音视频文件。");
  }
  if (!Bun.which("ffprobe") || !Bun.which("ffmpeg")) {
    throw new MediaImportError("ASR_SETUP_REQUIRED", "请先安装 FFmpeg 和 ffprobe，再导入音视频。", 503);
  }

  let temp: string | undefined;
  let timeout: AbortSignal | undefined;
  try {
    temp = mkdtempSync(join(root, ".upload-"));
    const source = await receiveMedia(request, temp, available);
    timeout = AbortSignal.timeout(225000);
    const signal = AbortSignal.any([request.signal, timeout]);
    const duration = await probe(source, ext, signal);
    const track = join(temp, "audio.m4a");
    await runMediaTool(
      [
        "ffmpeg",
        ...fileInput,
        "-nostdin",
        "-xerror",
        "-i",
        source,
        "-map",
        "0:a:0",
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
        "-t",
        String(maxMediaSeconds + 1),
        "-ac",
        "1",
        "-ar",
        "24000",
        "-c:a",
        "aac",
        "-b:a",
        "64k",
        track,
      ],
      signal
    );
    const seconds = await probe(track, ".m4a", signal);
    if (duration - seconds > Math.max(2, duration * 0.02)) throw invalidMedia();
    signal.throwIfAborted();
    const keep = request.headers.get("X-EchoNote-Keep-Video") === "1" && videoExtensions.includes(ext);
    const hasVideo = keep && (await inspectMediaTrack(source, "video", signal));
    signal.throwIfAborted();
    return commit(title, track, Math.ceil(seconds), hasVideo ? { path: source, ext } : undefined);
  } catch (err) {
    if (request.signal.aborted) throw new MediaImportError("IMPORT_CANCELLED", "已取消本地导入。");
    if (timeout?.aborted) throw new MediaImportError("IMPORT_TIMEOUT", "音轨提取超时，请先裁剪文件再试。");
    if ((err as NodeJS.ErrnoException)?.code === "ENOSPC" || diskAvailable(root) < reserveBytes / 2)
      throw noSpace();
    if (err instanceof MediaImportError) throw err;
    throw new MediaImportError("IMPORT_FAILED", "本机无法保存音轨，请检查文件和资料库写入权限。", 503);
  } finally {
    if (temp) rmSync(temp, { recursive: true, force: true });
  }
}
