import { fetchMedia, storeMedia, trustedAddress, wechatMediaHosts } from "../../services/media-access";
import { parseMediaUrl } from "../../../shared/url-parser";
import { z } from "zod";
import { existsSync, renameSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Platform, ResolverStrategyId, TargetLanguage, TranscriptSegment } from "../../../shared/domain";
import { DOUYIN_APP_UA, resolveDouyinNative, throwIfDouyinDenied } from "./douyin";
import { resolveWeiboNative, WEIBO_PC_UA } from "./weibo";

export interface ResolvedMedia {
  platform: Platform;
  resolverStrategy: ResolverStrategyId;
  title: string;
  author: string;
  coverUrl: string | null;
  durationSec: number | null;
  audioUrl: string | null;
  shownotesHtml: string | null;
  sourceLanguage: string | null;
  subtitleSegments: TranscriptSegment[] | null;
  presetTranslations?: Partial<Record<TargetLanguage, TranscriptSegment[]>>;
}

export class MediaResolveError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly step?: string,
    public readonly metadata?: Pick<ResolvedMedia, "title" | "author" | "durationSec">
  ) {
    super(message);
    this.name = "MediaResolveError";
  }
}

const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";

function parseClockToMs(clock: string): number {
  const clean = clock.trim().replace(",", ".");
  const parts = clean.split(":").map((p) => Number(p));
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 3) {
    const [h, m, s] = parts;
    return Math.round(((h ?? 0) * 3600 + (m ?? 0) * 60 + (s ?? 0)) * 1000);
  }
  if (parts.length === 2) {
    const [m, s] = parts;
    return Math.round(((m ?? 0) * 60 + (s ?? 0)) * 1000);
  }
  return 0;
}

export function sanitizeShownotesHtml(rawHtml: string | null | undefined): string | null {
  if (!rawHtml) return null;
  let clean = rawHtml
    .replace(/<(script|style|iframe|object|embed|form|meta|link)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<(script|style|iframe|object|embed|form|meta|link)\b[^>]*\/?>/gi, "")
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(href|src)\s*=\s*(["'])\s*(?:javascript|vbscript|data):[^"']*\2/gi, '$1=""');

  clean = clean.replace(/<(\/?)([a-zA-Z0-9-]+)([^>]*)>/g, (_m, slash: string, tag: string, attrs: string) => {
    const lower = tag.toLowerCase();
    const allowed = new Set([
      "p",
      "br",
      "h1",
      "h2",
      "h3",
      "h4",
      "ul",
      "ol",
      "li",
      "strong",
      "b",
      "em",
      "i",
      "blockquote",
      "hr",
      "span",
      "a",
      "img",
    ]);
    if (!allowed.has(lower)) return "";
    if (slash) return `</${lower}>`;
    if (lower === "a") {
      const href = attrs.match(/href\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      const url = href?.[1] ?? href?.[2] ?? "";
      if (/^https?:\/\//i.test(url)) {
        return `<a href="${url.replace(/"/g, "&quot;")}" target="_blank" rel="noreferrer noopener">`;
      }
      return "<a>";
    }
    if (lower === "img") {
      const src = attrs.match(/src\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      const url = src?.[1] ?? src?.[2] ?? "";
      if (/^https?:\/\//i.test(url)) {
        return `<img src="/api/proxy/image?url=${encodeURIComponent(url)}" alt="" loading="lazy" />`;
      }
      return "";
    }
    return `<${lower}>`;
  });

  return clean.trim() || null;
}

function escapePlainTextToHtml(text: string): string {
  return `<p>${text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\n/g, "<br/>")}</p>`;
}

function stripSubtitleTags(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseRawVttOrSrtEntries(content: string): TranscriptSegment[] {
  const blocks = content.replace(/\r\n/g, "\n").split(/\n{2,}/);
  const rawList: TranscriptSegment[] = [];

  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    const timeLineIdx = lines.findIndex((l) => l.includes("-->"));
    if (timeLineIdx < 0) continue;

    const timeLine = lines[timeLineIdx] ?? "";
    const match = timeLine.match(
      /(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3})\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3})/
    );
    if (!match?.[1] || !match?.[2]) continue;

    const startMs = parseClockToMs(match[1]);
    const endMs = Math.max(startMs + 500, parseClockToMs(match[2]));
    const text = stripSubtitleTags(lines.slice(timeLineIdx + 1).join(" "));
    if (!text) continue;

    const prev = rawList[rawList.length - 1];
    if (prev && prev.text === text) continue;
    rawList.push({ seq: rawList.length + 1, startMs, endMs, text });
  }

  return rawList;
}

export function parseVttOrSrtToSegments(content: string): TranscriptSegment[] {
  return mergeCompactSegments(parseRawVttOrSrtEntries(content));
}

function joinSubtitleFragments(parts: string[]): string {
  let out = "";
  for (const raw of parts) {
    const piece = raw.trim();
    if (!piece) continue;
    if (!out) {
      out = piece;
      continue;
    }
    const prevLast = out[out.length - 1] ?? "";
    const nextFirst = piece[0] ?? "";
    const bothCjk =
      /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(prevLast) &&
      /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(nextFirst);
    out += bothCjk ? piece : ` ${piece}`;
  }
  return out.replace(/\s+([，。！？；：、,.!?;:])/g, "$1").trim();
}

export function alignPresetTranslationSegments(
  primarySegments: TranscriptSegment[],
  rawTranslatedSegments: TranscriptSegment[]
): Array<{
  seq: number;
  startMs: number;
  endMs: number;
  sourceText: string;
  translatedText: string;
}> {
  const buckets: string[][] = primarySegments.map(() => []);

  for (const t of rawTranslatedSegments) {
    const midMs = (t.startMs + t.endMs) / 2;
    let bestIdx = -1;
    let bestOverlap = 0;

    for (let i = 0; i < primarySegments.length; i += 1) {
      const src = primarySegments[i];
      if (!src) continue;
      if (src.startMs <= midMs && midMs <= src.endMs) {
        const overlap = Math.min(t.endMs, src.endMs) - Math.max(t.startMs, src.startMs);
        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          bestIdx = i;
        }
      }
    }

    if (bestIdx < 0) {
      let maxOverlap = 0;
      for (let i = 0; i < primarySegments.length; i += 1) {
        const src = primarySegments[i];
        if (!src) continue;
        const overlap = Math.min(t.endMs, src.endMs) - Math.max(t.startMs, src.startMs);
        if (overlap > maxOverlap) {
          maxOverlap = overlap;
          bestIdx = i;
        }
      }
    }

    if (bestIdx >= 0) {
      buckets[bestIdx]?.push(t.text);
    }
  }

  return primarySegments.flatMap((src, i) => {
    const joined = joinSubtitleFragments(buckets[i] ?? []);
    if (!joined || joined === src.text.trim()) return [];
    return {
      seq: src.seq,
      startMs: src.startMs,
      endMs: src.endMs,
      sourceText: src.text,
      translatedText: joined,
    };
  });
}

export function mergeCompactSegments(
  rawList: Array<{ startMs: number; endMs: number; text: string }>,
  targetWindowMs = 22_000,
  maxChars = 180,
  separateRepeats = false
): TranscriptSegment[] {
  const merged: TranscriptSegment[] = [];
  let buf: { startMs: number; endMs: number; parts: string[]; charLen: number } | null = null;

  const flush = () => {
    if (!buf) return;
    const text = buf.parts
      .join(" ")
      .replace(/\s+([，。！？；：、,.!?;:])/g, "$1")
      .trim();
    if (text) {
      merged.push({
        seq: merged.length + 1,
        startMs: buf.startMs,
        endMs: buf.endMs,
        text,
      });
    }
    buf = null;
  };

  for (const [i, item] of rawList.entries()) {
    const t = item.text.trim();
    if (!t) continue;

    if (separateRepeats && (rawList[i - 1]?.text.trim() === t || rawList[i + 1]?.text.trim() === t)) {
      flush();
      merged.push({ seq: merged.length + 1, startMs: item.startMs, endMs: item.endMs, text: t });
      continue;
    }

    if (!buf) {
      buf = { startMs: item.startMs, endMs: item.endMs, parts: [t], charLen: t.length };
      continue;
    }

    const span = item.endMs - buf.startMs;
    const endsSentence = /[。！？.!?]$/.test(buf.parts[buf.parts.length - 1] ?? "");
    const gap = item.startMs - buf.endMs;

    if (gap > 3500 || buf.charLen + t.length > maxChars || (span >= targetWindowMs && endsSentence)) {
      flush();
      buf = { startMs: item.startMs, endMs: item.endMs, parts: [t], charLen: t.length };
    } else {
      buf.endMs = Math.max(buf.endMs, item.endMs);
      buf.parts.push(t);
      buf.charLen += t.length;
    }
  }
  flush();
  return merged;
}

export function detectLanguageFromText(sample: string): string {
  const cjk = (sample.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const kana = (sample.match(/[\u3040-\u30ff]/g) ?? []).length;
  const latin = (sample.match(/[A-Za-z]/g) ?? []).length;
  if (kana > 12 || (kana > 0 && latin === 0)) return "ja";
  if (cjk > 0 && latin === 0) return "zh";
  if (cjk >= Math.max(12, latin * 0.25)) return "zh";
  return "en";
}

const wechatPreview = z.object({
  errCode: z.literal(0),
  data: z.object({
    authorInfo: z.object({ nickname: z.string().optional() }).optional(),
    feedInfo: z.object({
      description: z.string().nullish(),
      coverUrl: z.string().nullish(),
      videoUrl: z.string().nullish(),
    }),
  }),
});

function wechatMediaUrl(value: string | null | undefined) {
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  return trustedAddress(url, wechatMediaHosts) ? url.href : null;
}

async function resolveWechat(url: string, signal?: AbortSignal): Promise<ResolvedMedia> {
  const source = parseMediaUrl(url);
  if (!source.ok || source.value.platform !== "wechat" || !source.value.externalId)
    throw new MediaResolveError("INVALID_URL", "请使用微信视频号分享链接。");
  const shortUri = source.value.externalId;
  const origin = "https://channels.weixin.qq.com";
  const response = await fetch(origin + "/finder-preview/api/feed/get_feed_info", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: origin,
      Referer: origin + "/finder-preview/pages/sph?id=" + shortUri,
    },
    body: JSON.stringify({ baseReq: { generalToken: "" }, shortUri }),
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
  }).catch(() => null);
  signal?.throwIfAborted();
  const parsed = wechatPreview.safeParse(response?.ok ? await response.json().catch(() => null) : null);
  if (!parsed.success)
    throw new MediaResolveError("WECHAT_PREVIEW_UNAVAILABLE", "视频号分享页不可用，请在微信中确认链接是否有效。", "读取分享页");
  const { authorInfo, feedInfo } = parsed.data.data;
  const description = feedInfo.description?.trim() ?? "";
  const author = authorInfo?.nickname?.trim() ?? "";
  const coverUrl = wechatMediaUrl(feedInfo.coverUrl);
  const media = wechatMediaUrl(feedInfo.videoUrl);
  const video = media && media !== coverUrl ? media : null;
  if (!description && !author && !coverUrl && !video)
    throw new MediaResolveError("WECHAT_PREVIEW_UNAVAILABLE", "分享页没有公开内容，请在微信中确认链接。", "读取分享页");
  return {
    platform: "wechat",
    resolverStrategy: video ? "wechat_video" : "wechat_preview",
    title: description.split(/\r?\n/, 1)[0]?.slice(0, 100) || "视频号 · " + (author || shortUri),
    author, coverUrl, audioUrl: video, durationSec: null,
    shownotesHtml: description ? escapePlainTextToHtml(description) : null,
    sourceLanguage: null, subtitleSegments: null,
  };
}

async function resolveXiaoyuzhou(url: string, signal?: AbortSignal): Promise<ResolvedMedia> {
  const res = await fetch(url, {
    redirect: "error",
    headers: { "User-Agent": BROWSER_UA, Accept: "text/html,application/xhtml+xml" },
    signal,
  });
  if (!res.ok) {
    throw new MediaResolveError(
      "XIAOYUZHOU_FETCH_FAILED",
      `小宇宙页面访问失败（HTTP ${res.status}），请确认单集链接是否公开有效。`
    );
  }
  const html = await res.text();
  const match = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!match?.[1]) {
    throw new MediaResolveError(
      "XIAOYUZHOU_PARSE_FAILED",
      "未能从小宇宙页面读取到单集元数据，可能页面结构变动或单集已下架。"
    );
  }

  let parsed: {
    props?: {
      pageProps?: {
        episode?: {
          title?: string;
          duration?: number;
          shownotes?: string;
          description?: string;
          enclosure?: { url?: string };
          media?: { source?: { url?: string } };
          image?: { picUrl?: string; largePicUrl?: string; middlePicUrl?: string };
          podcast?: { title?: string; image?: { picUrl?: string } };
        };
      };
    };
  };
  try {
    parsed = JSON.parse(match[1]);
  } catch {
    throw new MediaResolveError("XIAOYUZHOU_JSON_INVALID", "小宇宙单集数据解析异常。");
  }

  const ep = parsed.props?.pageProps?.episode;
  if (!ep?.title) {
    throw new MediaResolveError(
      "XIAOYUZHOU_EPISODE_MISSING",
      "该链接未包含有效的小宇宙单集信息，请确认粘贴的是 episode 链接。"
    );
  }

  const audioUrl = ep.enclosure?.url ?? ep.media?.source?.url ?? null;
  if (!audioUrl) {
    throw new MediaResolveError(
      "XIAOYUZHOU_NO_AUDIO",
      "未能提取该单集的音频地址，可能是付费单集或私密内容。"
    );
  }

  const coverUrl =
    ep.image?.middlePicUrl ?? ep.image?.largePicUrl ?? ep.image?.picUrl ?? ep.podcast?.image?.picUrl ?? null;

  const shownotesHtml = sanitizeShownotesHtml(
    ep.shownotes || (ep.description ? escapePlainTextToHtml(ep.description) : null)
  );

  return {
    platform: "xiaoyuzhou",
    resolverStrategy: "xiaoyuzhou_next_data",
    title: ep.title.trim(),
    author: ep.podcast?.title?.trim() || "小宇宙播客",
    coverUrl,
    durationSec: typeof ep.duration === "number" ? Math.round(ep.duration) : null,
    audioUrl,
    shownotesHtml,
    sourceLanguage: detectLanguageFromText(`${ep.title} ${ep.description ?? ""}`),
    subtitleSegments: null,
  };
}

type MediaCommand = ["yt-dlp" | "ffmpeg", ...string[]];

function startMediaTool(cmd: MediaCommand, stdin?: Uint8Array) {
  try {
    return Bun.spawn(cmd, { stdin, stdout: "pipe", stderr: "pipe" });
  } catch (error) {
    const tool = cmd[0];
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new MediaResolveError(
        tool === "yt-dlp" ? "YTDLP_NOT_FOUND" : "FFMPEG_NOT_FOUND",
        `请安装 ${tool}，确认启动 EchoNote 的环境能找到它，再重新运行。`
      );
    }
    throw new MediaResolveError("MEDIA_TOOL_START_FAILED", `无法启动 ${tool}，请检查安装和执行权限。`);
  }
}

async function runCommandCapture(
  cmd: MediaCommand,
  signal?: AbortSignal,
  stdin?: Uint8Array
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  signal?.throwIfAborted();
  const proc = startMediaTool(cmd, stdin);
  const onAbort = () => {
    try {
      proc.kill();
    } catch {
      return;
    }
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  signal?.removeEventListener("abort", onAbort);
  signal?.throwIfAborted();
  return { exitCode, stdout, stderr };
}

function buildYtDlpJsRuntimeArgs(platform: Platform): string[] {
  if (platform !== "youtube") return [];
  const bunRuntime = typeof Bun !== "undefined" && process.execPath ? `bun:${process.execPath}` : "bun";
  return ["--js-runtimes", "node", "--js-runtimes", "quickjs", "--js-runtimes", bunRuntime];
}

function buildYtDlpCookieArgs(cookiesBrowser?: string): string[] {
  const clean = cookiesBrowser?.trim();
  if (!clean) return [];
  return ["--cookies-from-browser", clean];
}

const ytDlpSteps = {
  resolve: "读取视频信息",
  subtitle: "获取字幕",
  download: "下载音轨",
  video: "下载视频",
};

type SubtitleFormat = { url: string; ext: string } | { data: string; ext: "srt" | "vtt" };
type SubtitleMap = Record<string, SubtitleFormat[]>;
type SubtitleTrack = { lang: string; format: SubtitleFormat };

type CaptionInfo = {
  language?: string;
  subtitles?: SubtitleMap;
  automatic_captions?: SubtitleMap;
};

function subtitleLanguage(lang: string) {
  return lang.toLowerCase().replace(/^ai-/, "").split("-")[0];
}

function originalSubtitle(info: CaptionInfo): SubtitleTrack | undefined {
  const automatic = info.automatic_captions ?? {};
  const original = Object.keys(automatic).find((lang) => lang.endsWith("-orig"));
  const language = info.language || original;
  for (const tracks of [info.subtitles ?? {}, automatic]) {
    const preferred = tracks === automatic ? original : language;
    for (const lang of new Set([preferred, ...Object.keys(tracks)])) {
      if (!lang || !/^[a-z]{2,3}(?:-[a-z0-9]+)*$/i.test(lang)) continue;
      if (language && subtitleLanguage(lang) !== subtitleLanguage(language)) continue;
      const formats = tracks[lang]?.filter((f) =>
        "data" in f
          ? f.ext === "vtt" || f.ext === "srt"
          : /^https?:\/\//.test(f.url) && !/[?&]tlang=/i.test(f.url)
      );
      if (!formats?.length) continue;
      const format =
        formats.find((f) => f.ext === "vtt") ?? formats.find((f) => f.ext === "srt") ?? formats[0]!;
      return { lang, format };
    }
  }
}

export async function runYtDlp(
  platform: Platform,
  action: keyof typeof ytDlpSteps,
  extraArgs: string[],
  input: string | Uint8Array,
  cookiesBrowser?: string,
  signal?: AbortSignal
): Promise<string | null> {
  const step = ytDlpSteps[action];
  const mediaError = (code: string, message: string) => new MediaResolveError(code, message, step);
  const { exitCode, stdout, stderr } = await runCommandCapture(
    [
      "yt-dlp",
      "--ignore-config",
      ...(platform === "youtube"
        ? ["--retries", "0", "--extractor-retries", "0", "--fragment-retries", "0"]
        : []),
      ...extraArgs,
      ...buildYtDlpJsRuntimeArgs(platform),
      ...buildYtDlpCookieArgs(cookiesBrowser),
      ...(typeof input === "string" ? [input] : ["--load-info-json", "-"]),
    ],
    signal,
    typeof input === "string" ? undefined : input
  );

  if (platform === "youtube" && /\bsign in to confirm you(?:['’]re| are) not a bot\b/i.test(stderr)) {
    const hint = cookiesBrowser?.trim()
      ? "已选择浏览器。请在该浏览器确认已登录并完成验证，确认有权访问后再重新运行。"
      : "请在官网完成验证。如有权限并同意使用登录状态，可在「引擎设置」中选择该浏览器后重新运行。";
    throw mediaError("YOUTUBE_VERIFICATION_REQUIRED", `YouTube 在${step}时要求人机验证。${hint}`);
  }

  if (
    /\bHTTP(?: ?Error)?[: ]+429\b|too many requests|rate[- ]limit(?:ed| exceeded| reached)\b/i.test(stderr)
  ) {
    throw mediaError(
      `${platform.toUpperCase()}_RATE_LIMITED`,
      `${step}时平台限制了访问频率${/\b429\b/.test(stderr) ? "（HTTP 429）" : ""}。请按平台要求等待。`
    );
  }
  const denied = stderr.match(/\bHTTP(?: ?Error)?[: ]+(401|403)\b/i);
  if (denied) {
    const status = denied[1] === "401" ? "401: Unauthorized" : "403: Forbidden";
    throw mediaError(
      action === "download" ? "AUDIO_DOWNLOAD_FAILED" : `${platform.toUpperCase()}_ACCESS_DENIED`,
      `${step}时平台拒绝访问（HTTP Error ${status}）。请在官网确认访问权限。`
    );
  }
  if (
    platform === "youtube" &&
    (/no supported javascript runtime/i.test(stderr) ||
      (exitCode !== 0 && /n challenge solving failed/i.test(stderr)))
  ) {
    throw mediaError(
      "YOUTUBE_JS_RUNTIME_REQUIRED",
      `${step}时 JavaScript 运行环境不可用。请检查 yt-dlp、受支持的 JavaScript 运行时和 EJS 组件。`
    );
  }
  if (/ff(?:mpeg|probe).*?(?:not found|not installed|is missing)/i.test(stderr)) {
    throw mediaError(
      "FFMPEG_NOT_FOUND",
      `${step}需要 FFmpeg。请安装 FFmpeg 并确认 ffmpeg 和 ffprobe 均可运行。`
    );
  }

  if (action === "subtitle" && /no subtitles for the requested languages/i.test(stderr)) return null;
  if (exitCode === 0) return stdout;

  const hint = /Video unavailable/i.test(stderr)
    ? "视频不可用（Video unavailable）。请确认链接仍有效且有权访问。"
    : "请检查网络、平台访问权限和 yt-dlp 版本。";
  const code =
    action === "download"
      ? "AUDIO_DOWNLOAD_FAILED"
      : action === "subtitle"
        ? `${platform.toUpperCase()}_SUBTITLE_FAILED`
        : `${platform.toUpperCase()}_RESOLVE_FAILED`;
  throw mediaError(code, `${step}失败。${hint}`);
}

async function readSubtitleText(
  platform: Platform,
  track: SubtitleTrack,
  workDir: string,
  cookiesBrowser?: string,
  signal?: AbortSignal
): Promise<string | null> {
  if ("data" in track.format) return track.format.data;
  const info = {
    id: "sub",
    title: "sub",
    url: track.format.url,
    subtitles: { [track.lang]: [track.format] },
  };
  mkdirSync(workDir, { recursive: true });
  const subDir = mkdtempSync(join(workDir, "subs-"));
  try {
    const result = await runYtDlp(
      platform,
      "subtitle",
      [
        "--skip-download",
        "--no-playlist",
        "--ignore-errors",
        "--write-subs",
        "--sub-langs",
        track.lang,
        "--convert-subs",
        "vtt",
        "-o",
        join(subDir, "sub.%(ext)s"),
      ],
      Buffer.from(JSON.stringify(info)),
      cookiesBrowser,
      signal
    );
    if (result === null) return null;
    const file = readdirSync(subDir).find((name) => /\.(vtt|srt)$/.test(name));
    return file ? readFileSync(join(subDir, file), "utf-8") : "";
  } finally {
    rmSync(subDir, { recursive: true, force: true });
  }
}

async function resolveViaYtDlp(
  platform: Exclude<Platform, "xiaoyuzhou">,
  url: string,
  workDir: string,
  cookiesBrowser?: string,
  signal?: AbortSignal
): Promise<ResolvedMedia> {
  const metadata = await runYtDlp(
    platform,
    "resolve",
    [
      "--dump-single-json",
      "--no-playlist",
      ...(platform === "bilibili" ? ["--write-subs", "--simulate"] : []),
    ],
    url,
    cookiesBrowser,
    signal
  );

  let info: CaptionInfo & {
    title?: string;
    uploader?: string;
    channel?: string;
    thumbnail?: string;
    duration?: number;
    description?: string;
    url?: string;
    formats?: Array<{ url?: string; acodec?: string; vcodec?: string; ext?: string; abr?: number }>;
  };
  try {
    info = JSON.parse(metadata ?? "");
  } catch {
    throw new MediaResolveError("YTDLP_JSON_INVALID", "平台元数据解析失败，请稍后重试。");
  }

  const details = {
    title: info.title?.trim() || `${platform} 视频`,
    author: info.uploader?.trim() || info.channel?.trim() || platform,
    durationSec: typeof info.duration === "number" ? Math.round(info.duration) : null,
  };
  let subtitleSegments: TranscriptSegment[] | null = null;
  const track = platform === "youtube" || platform === "bilibili" ? originalSubtitle(info) : undefined;
  if (track) {
    try {
      const text = await readSubtitleText(platform, track, workDir, cookiesBrowser, signal);
      if (text !== null) {
        subtitleSegments = parseVttOrSrtToSegments(text);
        if (!subtitleSegments.length) {
          throw new MediaResolveError(
            `${platform.toUpperCase()}_SUBTITLE_FAILED`,
            "获取字幕失败，未取得可读取的字幕。请检查平台访问权限，或导入本地字幕。",
            ytDlpSteps.subtitle
          );
        }
      }
    } catch (error) {
      if (error instanceof MediaResolveError) {
        throw new MediaResolveError(error.code, error.message, error.step, details);
      }
      throw error;
    }
  }

  const audioFormat = (info.formats ?? [])
    .filter((f) => f.url && f.acodec && f.acodec !== "none" && (!f.vcodec || f.vcodec === "none"))
    .sort((a, b) => (b.abr ?? 0) - (a.abr ?? 0))[0];

  const desc = info.description?.trim();
  const shownotesHtml = desc
    ? `<p>${desc
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/\n/g, "<br/>")}</p>`
    : null;

  const resolverStrategy: ResolverStrategyId =
    platform === "youtube"
      ? subtitleSegments
        ? "youtube_ytdlp_sub"
        : "youtube_ytdlp_audio"
      : platform === "bilibili"
        ? subtitleSegments
          ? "bilibili_ytdlp_sub"
          : "bilibili_ytdlp_audio"
        : platform === "weibo"
          ? "weibo_ytdlp"
          : "douyin_ytdlp";

  return {
    platform,
    resolverStrategy,
    ...details,
    coverUrl: info.thumbnail ?? null,
    audioUrl: audioFormat?.url ?? info.url ?? null,
    shownotesHtml,
    sourceLanguage:
      (subtitleSegments && track && subtitleLanguage(track.lang)) ||
      info.language ||
      detectLanguageFromText(`${info.title ?? ""} ${desc ?? ""}`),
    subtitleSegments,
  };
}

export function directMediaHeaders(platform: "xiaoyuzhou" | "douyin" | "weibo" | "wechat"): Record<string, string> {
  switch (platform) {
    case "xiaoyuzhou": return { "User-Agent": BROWSER_UA };
    case "wechat": return { "User-Agent": BROWSER_UA, Referer: "https://channels.weixin.qq.com/" };
    case "douyin": return { "User-Agent": DOUYIN_APP_UA };
    case "weibo": return { "User-Agent": WEIBO_PC_UA, Referer: "https://weibo.com/" };
  }
}

export async function downloadAudioToLocal(
  platform: Platform,
  sourceUrl: string,
  audioUrl: string | null,
  workDir: string,
  cookiesBrowser?: string,
  signal?: AbortSignal
): Promise<string> {
  mkdirSync(workDir, { recursive: true });
  const targetPath = join(workDir, "source.m4a");
  if (existsSync(targetPath)) return targetPath;

  if (platform === "xiaoyuzhou" && audioUrl) {
    const res = await fetchMedia(platform, audioUrl, { headers: directMediaHeaders(platform), signal });
    if (!res.ok) {
      throw new MediaResolveError("AUDIO_DOWNLOAD_FAILED", `音频下载失败（HTTP ${res.status}）。`);
    }
    await storeMedia(res, targetPath);
    return targetPath;
  }

  if ((platform === "douyin" || platform === "weibo" || platform === "wechat") && audioUrl) {
    const rawMediaPath = join(workDir, `${platform}_raw.mp4`);
    const res = await fetchMedia(platform, audioUrl, { headers: directMediaHeaders(platform), signal });
    if (platform === "douyin") throwIfDouyinDenied(res, "下载媒体");
    if (!res.ok) {
      throw new MediaResolveError("AUDIO_DOWNLOAD_FAILED", `媒体流下载失败（HTTP ${res.status}）。`);
    }
    await storeMedia(res, rawMediaPath);
    const partial = join(workDir, "partial.m4a");
    try {
      const extract = await runCommandCapture(
        [
          "ffmpeg",
          "-y",
          "-protocol_whitelist",
          "file,pipe",
          "-format_whitelist",
          "mov,mp4,m4a,3gp,3g2,mj2,aac,mp3,matroska,webm,flv",
          "-i",
          rawMediaPath,
          "-vn",
          "-c:a",
          "aac",
          "-b:a",
          "128k",
          "-loglevel",
          "error",
          partial,
        ],
        signal
      );
      if (extract.exitCode !== 0 || !existsSync(partial)) {
        throw new MediaResolveError("AUDIO_EXTRACT_FAILED", "媒体格式不可用，未能提取音轨。");
      }
      renameSync(partial, targetPath);
      return targetPath;
    } finally {
      rmSync(rawMediaPath, { force: true });
      rmSync(partial, { force: true });
    }
  }

  const outTemplate = join(workDir, "source.%(ext)s");
  await runYtDlp(
    platform,
    "download",
    ["--no-playlist", "-x", "--audio-format", "m4a", "--audio-quality", "5", "-o", outTemplate],
    sourceUrl,
    cookiesBrowser,
    signal
  );
  if (existsSync(targetPath)) return targetPath;

  const audioFile = readdirSync(workDir).find((f) =>
    /^source\.(?:m4a|aac|opus|ogg|mp3|webm|flac|wav)$/.test(f)
  );
  if (!audioFile) {
    throw new MediaResolveError("AUDIO_FILE_MISSING", "下载完成但未找到本地音频文件。");
  }
  return join(workDir, audioFile);
}

type ResolverFn = (
  url: string,
  workDir: string,
  cookiesBrowser?: string,
  signal?: AbortSignal
) => Promise<ResolvedMedia>;

const PLATFORM_RESOLVERS: Record<Platform, ResolverFn> = {
  wechat: (url, _workDir, _cookies, signal) => resolveWechat(url, signal),
  xiaoyuzhou: (url, _workDir, _cookies, signal) => resolveXiaoyuzhou(url, signal),
  youtube: (url, workDir, cookies, signal) => resolveViaYtDlp("youtube", url, workDir, cookies, signal),
  bilibili: (url, workDir, cookies, signal) => resolveViaYtDlp("bilibili", url, workDir, cookies, signal),
  douyin: async (url, workDir, cookies, signal) => {
    try {
      return await resolveDouyinNative(url, signal);
    } catch (nativeErr) {
      if (nativeErr instanceof MediaResolveError || signal?.aborted) throw nativeErr;
      if (cookies?.trim()) {
        return resolveViaYtDlp("douyin", url, workDir, cookies, signal);
      }
      throw nativeErr;
    }
  },
  weibo: async (url, workDir, cookies, signal) => {
    try {
      return await resolveWeiboNative(url, signal);
    } catch (nativeErr) {
      if (cookies?.trim()) {
        return resolveViaYtDlp("weibo", url, workDir, cookies, signal);
      }
      throw nativeErr;
    }
  },
};

export async function resolveMediaMetadata(
  platform: Platform,
  normalizedUrl: string,
  workDir: string,
  cookiesBrowser?: string,
  signal?: AbortSignal
): Promise<ResolvedMedia> {
  const resolver = PLATFORM_RESOLVERS[platform];
  return resolver(normalizedUrl, workDir, cookiesBrowser, signal);
}
