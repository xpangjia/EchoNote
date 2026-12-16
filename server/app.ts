import { acceptsLink, blockedPlatformHint } from "../shared/platform-policy";
import { readingRows, renderRows, readingModes } from "../shared/reader";
import { trustedAddress, fetchMedia, validMediaType } from "./services/media-access";
import { existsSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { bodyLimit } from "hono/body-limit";
import { importLocalMedia, MediaImportError } from "./services/local-media";
import { mediaConsent } from "../shared/local-media";
import { maxSubtitleBytes, readSubtitles } from "./services/subtitles";
import { detectLanguageFromText } from "./adapters/platforms/resolver";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import {
  formatDurationSec,
  formatTimestamp,
  LIBRARY_STATES,
  PLATFORM_REGISTRY,
  RESOLVER_STRATEGY_REGISTRY,
  SUMMARY_PRESETS,
  TARGET_LANGUAGE_REGISTRY,
  TARGET_LANGUAGES,
  type MediaItemDetail,
  type TargetLanguage,
} from "../shared/domain";
import { parseMediaUrl } from "../shared/url-parser";
import { EchoNoteStore, SettingsConflict } from "./db/store";
import { detectRuntimeCapabilities } from "./services/capabilities";
import { ItemEventBus } from "./services/event-bus";
import { modelFailure, PipelineOrchestrator } from "./services/pipeline";
import { ENGINE_TASKS } from "../shared/engines";
import { probeModel } from "./services/model-probes";
import { LlmClientError } from "./adapters/llm/client";
import { WEIBO_PC_UA } from "./adapters/platforms/weibo";

const ALLOWED_IMAGE_HOST_SUFFIXES = [
  "xyzcdn.net",
  "xiaoyuzhoufm.com",
  "ytimg.com",
  "ggpht.com",
  "hdslb.com",
  "bilivideo.com",
  "douyinpic.com",
  "douyinstatic.com",
  "byteimg.com",
  "bytecdn.com",
  "pstatp.com",
  "sinaimg.cn",
  "weibocdn.com",
  "weibo.com",
];

const MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
};

const ImportOptionsSchema = z.object({
  autoSummarize: z.boolean().default(true),
  summaryPreset: z.enum(SUMMARY_PRESETS).default("deep-notes"),
  summaryInstruction: z.string().max(2000).optional(),
  autoTranslate: z.boolean().default(false),
  targetLang: z.enum(TARGET_LANGUAGES).optional(),
  maxMinutes: z.number().int().min(0).max(360).default(0),
});

const CreateItemSchema = ImportOptionsSchema.extend({
  input: z.string().min(1, "请粘贴视频或播客链接"),
});

const LibraryStateSchema = z.object({ libraryState: z.enum(LIBRARY_STATES) }).strict();

const RegenerateSummarySchema = z.object({
  preset: z.enum(SUMMARY_PRESETS).default("custom"),
  instruction: z.string().max(2000).default(""),
  async: z.boolean().default(false),
});

const CreateTranslationSchema = z.object({
  regenerate: z.boolean().default(false),
  targetLang: z.enum(TARGET_LANGUAGES),
  async: z.boolean().default(false),
});

const serviceAddress = z
  .string()
  .trim()
  .max(300)
  .refine((value) => {
    if (!value) return true;
    try {
      const url = new URL(value);
      return /^https?:\/\//i.test(value) && !url.username && !url.password && !/[?#\\\s]/.test(value);
    } catch {
      return false;
    }
  }, "请填写 http 或 https 服务地址，移除用户名、密码、参数和片段。");

const UpdateSettingsSchema = z.object({
  asrProvider: z.enum(["local_whisper", "openai_compatible"]).optional(),
  whisperModelPath: z.string().max(500).optional(),
  asrBaseUrl: serviceAddress.optional(),
  asrApiKey: z.string().max(500).optional(),
  asrModel: z.string().max(120).optional(),
  llmProvider: z.enum(["ollama", "openai_compatible", "anthropic"]).optional(),
  llmBaseUrl: serviceAddress.optional(),
  llmApiKey: z.string().max(500).optional(),
  llmModel: z.string().max(120).optional(),
  translationProvider: z.enum(["inherit", "ollama", "openai_compatible", "anthropic"]).optional(),
  translationBaseUrl: serviceAddress.optional(),
  translationApiKey: z.string().max(500).optional(),
  translationModel: z.string().max(120).optional(),
  cookiesBrowser: z.enum(["", "chrome", "safari", "firefox", "edge"]).optional(),
});

function buildExportMarkdown(
  item: MediaItemDetail,
  type: "summary" | "translation" | "transcript",
  versionId?: string,
  lang?: TargetLanguage
): { filename: string; markdown: string } {
  const safeTitle = item.title.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 60) || item.id;
  const header = [
    `# ${item.title}`,
    "",
    `- 平台：${PLATFORM_REGISTRY[item.platform].label}`,
    item.resolverStrategy ? `- 解析方案：${RESOLVER_STRATEGY_REGISTRY[item.resolverStrategy].label}` : null,
    item.author ? `- 创作者：${item.author}` : null,
    item.durationSec ? `- 时长：${formatDurationSec(item.durationSec)}` : null,
    item.sourceUrl ? `- 原链接：${item.sourceUrl}` : null,
    "",
    "---",
    "",
  ]
    .filter((line): line is string => line !== null)
    .join("\n");

  if (type === "summary") {
    const target = (versionId ? item.summaries.find((s) => s.id === versionId) : item.summaries[0]) ?? null;
    const body = target
      ? `## AI 总结（v${target.versionNumber} · ${target.title}）\n\n> 需求指令：${target.instruction}\n> 生成模型：${target.model}\n\n${target.content}`
      : "暂无 AI 总结稿。";
    return { filename: `${safeTitle}-AI总结.md`, markdown: `${header}${body}\n` };
  }

  if (type === "translation") {
    const tr = (lang ? item.translations.find((t) => t.targetLang === lang) : item.translations[0]) ?? null;
    if (!tr || tr.entries.length === 0) {
      return { filename: `${safeTitle}-翻译稿.md`, markdown: `${header}暂无翻译稿。\n` };
    }
    const langLabel = TARGET_LANGUAGE_REGISTRY[tr.targetLang].label;
    const body = renderRows(readingRows(item.segments, tr.entries), "bilingual", "md");
    return {
      filename: `${safeTitle}-${tr.targetLang}-翻译稿.md`,
      markdown: `${header}## 翻译稿（${langLabel}）\n\n${body}\n`,
    };
  }

  const body = item.segments.map((s) => `- **[${formatTimestamp(s.startMs)}]** ${s.text}`).join("\n");
  return {
    filename: `${safeTitle}-逐字稿.md`,
    markdown: `${header}## 逐字稿\n\n${body}\n`,
  };
}

export interface CreateAppOptions {
  store: EchoNoteStore;
  clientDistDir?: string;
  autoStartPipeline?: boolean;
}

export function createApp(options: CreateAppOptions) {
  const { store, clientDistDir, autoStartPipeline = true } = options;
  const bus = new ItemEventBus();
  const orchestrator = new PipelineOrchestrator(store, bus);
  const app = new Hono();

  app.use("*", async (c, next) => {
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Frame-Options", "DENY");
    const host = (c.req.header("host") ?? "").toLowerCase();
    if (host && !/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(host)) {
      return c.json({ error: { code: "FORBIDDEN_HOST", message: "拒绝非本机 Host 访问。" } }, 403);
    }
    const origin = c.req.header("origin");
    if (
      (origin && origin !== "http://" + (host || new URL(c.req.url).host)) ||
      (c.req.path.startsWith("/api/") &&
        ["cross-site", "same-site"].includes(c.req.header("sec-fetch-site") ?? ""))
    ) {
      return c.json({ error: { code: "FORBIDDEN_ORIGIN", message: "拒绝跨站请求。" } }, 403);
    }
    await next();
  });

  // The larger Bun request ceiling is for raw media only. JSON requests stay small.
  const limitJson = bodyLimit({
    maxSize: 2 * 1024 * 1024,
    onError: (c) => c.json({ error: { code: "TOO_LARGE", message: "请求内容过大。" } }, 413),
  });
  app.use("/api/*", (c, next) =>
    c.req.path === "/api/local-media" || c.req.path === "/api/subtitles" ? next() : limitJson(c, next)
  );

  const changed = (request: Request) =>
    (request.headers.has("origin") || request.headers.has("X-EchoNote-Revision")) &&
    request.headers.get("X-EchoNote-Revision") !== store.getPublicSettings().revision;
  const conflict = {
    error: { code: "SETTINGS_CHANGED", message: "引擎或浏览器授权已变更，请打开引擎设置，核对后再操作。" },
  };
  app.get("/api/ready", (c) => c.json({ ok: true, service: "echonote" }));
  app.get("/api/health", async (c) => {
    const capabilities = await detectRuntimeCapabilities(store.getSettings());
    return c.json({
      ok: true,
      service: "echonote",
      timestamp: new Date().toISOString(),
      capabilities,
    });
  });

  app.get("/api/items", (c) => {
    const q = c.req.query("q");
    return c.json({ items: store.listItems(q) });
  });

  const consentError = {
    code: "ASR_CONFIRMATION_REQUIRED",
    message: "语音服务设置已变化，请刷新后重新确认音频发送目标。",
  };
  const confirmed = (request: Request) =>
    (request.headers.get("X-EchoNote-ASR") ?? "") === mediaConsent(store.getSettings());

  let receivingMedia = false;
  app.post("/api/local-media", async (c) => {
    const request = c.req.raw;
    if (changed(request)) return c.json(conflict, 409);
    if (!confirmed(request)) return c.json({ error: consentError }, 409);
    if (receivingMedia) {
      return c.json({ error: { code: "BUSY", message: "正在导入其他文件，请稍后再试。" } }, 409);
    }
    receivingMedia = true;
    try {
      const item = await importLocalMedia(
        request,
        c.req.query("name")?.trim() ?? "",
        store.audioRoot,
        (title, track, duration) => {
          if (changed(request) || !confirmed(request))
            throw new MediaImportError(consentError.code, consentError.message, 409);
          const saved = store.importLocalMedia(title, track, duration);
          if (autoStartPipeline) orchestrator.continueFullTranscription(saved.id);
          return store.getItemDetail(saved.id)!;
        }
      );
      return c.json({ item }, 201);
    } catch (err) {
      if (!(err instanceof MediaImportError)) throw err;
      return c.json({ error: { code: err.code, message: err.message } }, err.status);
    } finally {
      receivingMedia = false;
    }
  });

  app.post(
    "/api/subtitles",
    bodyLimit({
      maxSize: maxSubtitleBytes,
      onError: (c) =>
        c.json({ error: { code: "FILE_TOO_LARGE", message: "请导入不超过 2 MiB 的字幕文件。" } }, 413),
    }),
    async (c) => {
      const name = c.req.query("name")?.trim() ?? "";
      if (!/^[^/\\\x00-\x1F]{1,240}\.(srt|vtt)$/i.test(name)) {
        return c.json({ error: { code: "INVALID_FILENAME", message: "请选择 SRT 或 VTT 字幕文件。" } }, 400);
      }
      let segments;
      try {
        segments = readSubtitles(await c.req.arrayBuffer());
      } catch (err) {
        return c.json(
          {
            error: {
              code: "INVALID_SUBTITLE",
              message: err instanceof Error ? err.message : "字幕无法读取。",
            },
          },
          400
        );
      }
      const language = detectLanguageFromText(
        segments
          .slice(0, 12)
          .map((row) => row.text)
          .join(" ")
      );
      const title = name.slice(0, -4).trim() || "本地字幕";
      const id = c.req.query("itemId");
      if (id === undefined) return c.json({ item: store.importSubtitles(title, segments, language) }, 201);
      if (orchestrator.isRunning(id)) {
        return c.json({ error: { code: "BUSY", message: "这条笔记仍在处理中。" } }, 409);
      }
      const item = store.recoverSubtitles(id, title, segments, language);
      if (item === "missing") return c.json({ error: { code: "NOT_FOUND", message: "未找到该记录。" } }, 404);
      if (item === "conflict")
        return c.json(
          { error: { code: "CANNOT_ATTACH_SUBTITLES", message: "此笔记不支持补充字幕，请刷新后查看。" } },
          409
        );
      return c.json({ item });
    }
  );

  app.post("/api/items", async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: { code: "BAD_JSON", message: "请求体不是合法的 JSON。" } }, 400);
    }

    const parsedBody = CreateItemSchema.safeParse(rawBody);
    if (!parsedBody.success) {
      return c.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: parsedBody.error.issues[0]?.message ?? "参数校验失败",
          },
        },
        400
      );
    }

    if (changed(c.req.raw)) return c.json(conflict, 409);
    const { input, ...importOptions } = parsedBody.data;
    const urlRes = parseMediaUrl(input);
    if (!urlRes.ok) {
      return c.json({ error: { code: urlRes.code, message: urlRes.message } }, 400);
    }

    if (!acceptsLink(urlRes.value.platform)) {
      return c.json({ error: { code: "PLATFORM_DISABLED", message: blockedPlatformHint } }, 403);
    }
    const item = store.createItem({
      platform: urlRes.value.platform,
      sourceUrl: urlRes.value.normalizedUrl,
      externalId: urlRes.value.externalId,
      importOptions,
    });

    if (autoStartPipeline) {
      orchestrator.startPipeline(item.id, importOptions);
    }

    return c.json({ item }, 201);
  });

  app.get("/api/items/:id", (c) => {
    const detail = store.getItemDetail(c.req.param("id"));
    if (!detail) {
      return c.json({ error: { code: "NOT_FOUND", message: "未找到该记录。" } }, 404);
    }
    return c.json({ item: detail });
  });

  app.patch("/api/items/:id/library", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = LibraryStateSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: "VALIDATION_ERROR", message: "请选择有效的笔记状态。" } }, 400);
    }
    const item = store.setLibraryState(c.req.param("id"), parsed.data.libraryState);
    if (!item) return c.json({ error: { code: "NOT_FOUND", message: "未找到该记录。" } }, 404);
    return c.json({ item });
  });

  app.delete("/api/items/:id", (c) => {
    const id = c.req.param("id");
    orchestrator.cancel(id);
    for (const lang of TARGET_LANGUAGES) orchestrator.cancelTranslation(id, lang);
    const deleted = store.deleteItem(id);
    if (!deleted) {
      return c.json({ error: { code: "NOT_FOUND", message: "未找到该记录。" } }, 404);
    }
    return c.json({ ok: true });
  });

  app.post("/api/items/:id/cancel", (c) => {
    const id = c.req.param("id");
    const cancelled = orchestrator.cancel(id);
    return c.json({ ok: true, cancelled });
  });

  app.post("/api/items/:id/retry", async (c) => {
    const id = c.req.param("id");
    let overrides: unknown;
    try {
      const body = await c.req.text();
      overrides = body.trim() ? JSON.parse(body) : {};
    } catch {
      return c.json({ error: { code: "BAD_JSON", message: "请求体不是合法 JSON。" } }, 400);
    }
    const item = store.getItemDetail(id);
    if (!item) {
      return c.json({ error: { code: "NOT_FOUND", message: "未找到该记录。" } }, 404);
    }
    if (changed(c.req.raw)) return c.json(conflict, 409);
    if (item.platform === "local_media") {
      if (!confirmed(c.req.raw)) return c.json({ error: consentError }, 409);
      if (!orchestrator.continueFullTranscription(id)) {
        return c.json(
          { error: { code: "CANNOT_CONTINUE", message: "请检查是否已有转写任务或本机音轨已移除。" } },
          409
        );
      }
      return c.json({ ok: true });
    }
    if (item.platform === "local" || item.resolverStrategy === "local_subtitle")
      return c.json(
        { error: { code: "LOCAL_SOURCE", message: "本地字幕无需重新解析，请直接生成总结或译文。" } },
        409
      );
    if (!acceptsLink(item.platform))
      return c.json({ error: { code: "PLATFORM_DISABLED", message: blockedPlatformHint } }, 403);
    if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) {
      return c.json({ error: { code: "VALIDATION_ERROR", message: "重试选项必须是对象。" } }, 400);
    }
    if (orchestrator.isRunning(id)) {
      return c.json({ error: { code: "BUSY", message: "这条笔记仍在处理中。" } }, 409);
    }
    const parsed = ImportOptionsSchema.safeParse({ ...store.getImportOptions(id), ...overrides });
    if (!parsed.success) {
      return c.json({ error: { code: "VALIDATION_ERROR", message: "请检查重试选项。" } }, 400);
    }
    const through = item.transcribedSec ?? (item.segments.at(-1)?.endMs ?? 0) / 1000;
    const cutoff = Math.min(
      item.durationSec || Infinity,
      parsed.data.maxMinutes ? parsed.data.maxMinutes * 60 : Infinity
    );
    const resume = item.localAudioPath && item.transcriptSource !== "subtitle" && through < cutoff;
    if (resume) {
      if (!orchestrator.continueFullTranscription(id, parsed.data))
        return c.json({ error: { code: "CANNOT_CONTINUE", message: "暂时不能继续转写。" } }, 409);
    } else orchestrator.startPipeline(id, parsed.data);
    return c.json({ ok: true });
  });

  app.post("/api/items/:id/continue", (c) => {
    const id = c.req.param("id");
    if (store.getItemDetail(id)?.platform === "local_media" && !confirmed(c.req.raw)) {
      return c.json({ error: consentError }, 409);
    }
    if (changed(c.req.raw)) return c.json(conflict, 409);
    const started = orchestrator.continueFullTranscription(id);
    if (!started) {
      return c.json(
        { error: { code: "CANNOT_CONTINUE", message: "当前条目不可续转（可能正在运行或无本地音频缓存）。" } },
        409
      );
    }
    return c.json({ ok: true });
  });

  app.get("/api/items/:id/events", (c) => {
    const id = c.req.param("id");
    return streamSSE(c, async (stream) => {
      let unsubscribe = () => {};
      unsubscribe = bus.subscribe(id, (ev) => {
        stream
          .writeSSE({
            event: ev.type,
            data: JSON.stringify(ev),
          })
          .catch(() => {
            unsubscribe();
          });
      });

      const heartbeat = setInterval(() => {
        stream.writeSSE({ event: "ping", data: "{}" }).catch(() => {
          clearInterval(heartbeat);
          unsubscribe();
        });
      }, 15_000);

      await new Promise<void>((resolveDone) => {
        stream.onAbort(() => {
          clearInterval(heartbeat);
          unsubscribe();
          resolveDone();
        });
      });
    });
  });

  app.delete("/api/items/:id/audio-cache", (c) => {
    const id = c.req.param("id");
    if (orchestrator.isRunning(id) || !store.clearAudioCache(id))
      return c.json({ error: { code: "CACHE_UNAVAILABLE", message: "只能清理已完成转写的下载音频。" } }, 409);
    return c.json({ ok: true });
  });

  app.get("/api/items/:id/audio", async (c) => {
    const item = store.getItemDetail(c.req.param("id"));
    if (!item) return c.text("Not found", 404);

    if (item.localAudioPath && store.ownsAudio(item.id, item.localAudioPath)) {
      const fileSize = statSync(item.localAudioPath).size;
      const range = c.req.header("range");
      const contentType = item.localAudioPath.endsWith(".mp3") ? "audio/mpeg" : "audio/mp4";
      const attachment: Record<string, string> = {};
      if (c.req.query("download") === "1") {
        const filename = encodeURIComponent(item.title).replace(/'/g, "%27");
        const extension = contentType === "audio/mpeg" ? ".mp3" : ".m4a";
        attachment["Content-Disposition"] = "attachment; filename*=UTF-8''" + filename + extension;
      }

      if (range) {
        const match = range.match(/bytes=(\d+)-(\d*)/);
        if (match?.[1]) {
          const start = Number.parseInt(match[1], 10);
          const end = match[2] ? Math.min(fileSize - 1, Number.parseInt(match[2], 10)) : fileSize - 1;
          if (start >= fileSize || start > end) {
            return new Response(null, {
              status: 416,
              headers: { "Content-Range": `bytes */${fileSize}` },
            });
          }
          const slice = Bun.file(item.localAudioPath).slice(start, end + 1);
          return new Response(slice, {
            status: 206,
            headers: {
              ...attachment,
              "Content-Type": contentType,
              "Accept-Ranges": "bytes",
              "Content-Range": `bytes ${start}-${end}/${fileSize}`,
              "Content-Length": String(end - start + 1),
            },
          });
        }
      }

      return new Response(Bun.file(item.localAudioPath), {
        status: 200,
        headers: {
          ...attachment,
          "Content-Type": contentType,
          "Accept-Ranges": "bytes",
          "Content-Length": String(fileSize),
        },
      });
    }

    if (item.audioUrl && acceptsLink(item.platform)) {
      const headers: Record<string, string> = { "User-Agent": "Mozilla/5.0" };
      const range = c.req.header("range");
      if (range) headers.Range = range;
      const upstream = await fetchMedia(item.platform, item.audioUrl, {
        headers,
        signal: c.req.raw.signal,
      }).catch(() => null);
      if (!upstream || !upstream.ok || !validMediaType(upstream)) {
        await upstream?.body?.cancel();
        return c.text("Media unavailable", 502);
      }
      const resHeaders = new Headers();
      for (const h of ["content-type", "content-length", "content-range", "accept-ranges"]) {
        const v = upstream.headers.get(h);
        if (v) resHeaders.set(h, v);
      }
      return new Response(upstream.body, { status: upstream.status, headers: resHeaders });
    }

    return c.text("Audio unavailable", 404);
  });

  app.get("/api/proxy/image", async (c) => {
    const rawUrl = c.req.query("url");
    if (!rawUrl) return c.text("Missing url", 400);
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return c.text("Invalid url", 400);
    }
    const host = parsed.hostname.toLowerCase();
    if (!trustedAddress(parsed, ALLOWED_IMAGE_HOST_SUFFIXES)) return c.text("Host not allowed", 403);

    try {
      const headers: Record<string, string> = { "User-Agent": WEIBO_PC_UA };
      if (
        host === "sinaimg.cn" ||
        host.endsWith(".sinaimg.cn") ||
        host === "weibocdn.com" ||
        host.endsWith(".weibocdn.com") ||
        host === "weibo.com" ||
        host.endsWith(".weibo.com")
      ) {
        headers.Referer = "https://weibo.com/";
      }
      const res = await fetch(parsed.toString(), {
        headers,
        redirect: "error",
      });
      if (
        !res.ok ||
        !/^image\/(jpeg|png|webp|avif|gif)(?:;|$)/i.test(res.headers.get("content-type") ?? "")
      ) {
        await res.body?.cancel();
        return c.text("Upstream error", 502);
      }
      return new Response(res.body, {
        status: 200,
        headers: {
          "Content-Type": res.headers.get("content-type") ?? "image/jpeg",
          "Cache-Control": "public, max-age=86400",
        },
      });
    } catch {
      return c.text("Fetch failed", 502);
    }
  });

  app.post("/api/items/:id/summaries", async (c) => {
    const id = c.req.param("id");
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: { code: "BAD_JSON", message: "请求体不是合法 JSON。" } }, 400);
    }

    const parsed = RegenerateSummarySchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "参数无效" } },
        400
      );
    }

    if (changed(c.req.raw)) return c.json(conflict, 409);
    if (orchestrator.isRunning(id)) {
      return c.json({ error: { code: "BUSY", message: "这条笔记仍在处理中。" } }, 409);
    }
    if (parsed.data.async) {
      const targetItem = store.getItemDetail(id);
      if (!targetItem) {
        return c.json({ error: { code: "NOT_FOUND", message: "未找到该记录。" } }, 404);
      }
      if (targetItem.segments.length === 0) {
        return c.json(
          { error: { code: "NO_TRANSCRIPT", message: "请等待逐字稿生成后再创建 AI 总结。" } },
          409
        );
      }
      orchestrator.regenerateSummary(id, parsed.data.preset, parsed.data.instruction, true).catch(() => {
        /* The orchestrator persists the failure for the reader. */
      });
      return c.json({ started: true }, 202);
    }

    try {
      const summary = await orchestrator.regenerateSummary(id, parsed.data.preset, parsed.data.instruction);
      return c.json({ summary }, 201);
    } catch (err) {
      const code = err instanceof LlmClientError ? err.code : "SUMMARY_FAILED";
      const message = code === "NO_TRANSCRIPT" ? "请先生成原文。" : modelFailure("总结", err);
      return c.json(
        { error: { code, message } },
        code === "NO_TRANSCRIPT" || code === "TASK_CANCELLED" ? 409 : 500
      );
    }
  });

  app.delete("/api/items/:id/summaries/:summaryId", (c) => {
    const ok = store.deleteSummaryVersion(c.req.param("id"), c.req.param("summaryId"));
    if (!ok) {
      return c.json({ error: { code: "NOT_FOUND", message: "总结版本不存在。" } }, 404);
    }
    return c.json({ ok: true });
  });

  app.post("/api/items/:id/translations", async (c) => {
    const id = c.req.param("id");
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: { code: "BAD_JSON", message: "请求体不是合法 JSON。" } }, 400);
    }

    const parsed = CreateTranslationSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "参数无效" } },
        400
      );
    }

    if (changed(c.req.raw)) return c.json(conflict, 409);
    const run = () =>
      orchestrator.generateTranslationSync(
        id,
        parsed.data.targetLang,
        undefined,
        undefined,
        parsed.data.regenerate
      );
    if (parsed.data.async) {
      const targetItem = store.getItemDetail(id);
      if (!targetItem) {
        return c.json({ error: { code: "NOT_FOUND", message: "未找到该记录。" } }, 404);
      }
      if (targetItem.segments.length === 0) {
        return c.json({ error: { code: "NO_TRANSCRIPT", message: "请等待逐字稿生成后再创建翻译稿。" } }, 409);
      }
      void run().catch(() => {
        /* Stored against the individual job. */
      });
      return c.json({ started: true, targetLang: parsed.data.targetLang }, 202);
    }

    try {
      const translation = await run();
      return c.json({ translation }, 201);
    } catch (err) {
      const code = err instanceof LlmClientError ? err.code : "TRANSLATION_FAILED";
      const conflict = ["NO_TRANSCRIPT", "TRANSLATION_STALE", "TASK_CANCELLED", "TASK_REPLACED"].includes(
        code
      );
      const message = conflict && err instanceof LlmClientError ? err.message : modelFailure("翻译", err);
      return c.json({ error: { code, message } }, conflict ? 409 : 500);
    }
  });

  app.post("/api/items/:id/translations/:lang/cancel", (c) => {
    const lang = z.enum(TARGET_LANGUAGES).safeParse(c.req.param("lang"));
    if (!lang.success) return c.json({ error: { code: "VALIDATION_ERROR", message: "目标语言无效。" } }, 400);
    return c.json({ ok: true, cancelled: orchestrator.cancelTranslation(c.req.param("id"), lang.data) });
  });

  app.get("/api/items/:id/translations/:lang/versions/:versionId", (c) => {
    const lang = z.enum(TARGET_LANGUAGES).safeParse(c.req.param("lang"));
    if (!lang.success) return c.json({ error: { code: "VALIDATION_ERROR", message: "目标语言无效。" } }, 400);
    const version = store.getTranslationVersion(c.req.param("id"), lang.data, c.req.param("versionId"));
    if (!version) return c.json({ error: { code: "NOT_FOUND", message: "译文版本不存在。" } }, 404);
    return c.json({ version });
  });

  app.get("/api/items/:id/export", (c) => {
    const item = store.getItemDetail(c.req.param("id"));
    if (!item) return c.text("Not found", 404);

    const rawType = c.req.query("type");
    const type = rawType === "translation" || rawType === "transcript" ? rawType : "summary";
    const versionId = c.req.query("versionId");
    const lang = c.req.query("lang") as TargetLanguage | undefined;

    const mode = c.req.query("mode");
    const format = c.req.query("format") ?? "md";
    if (mode || format !== "md") {
      const view = mode ?? (type === "translation" ? "bilingual" : "source");
      if (
        (view !== "source" && view !== "bilingual" && view !== "translated") ||
        (format !== "srt" && format !== "vtt" && format !== "md")
      )
        return c.text("Invalid format", 400);
      if (lang && !TARGET_LANGUAGES.includes(lang)) return c.text("Invalid language", 400);
      const tr = lang ? item.translations.find((t) => t.targetLang === lang) : item.translations[0];
      const rows = readingRows(item.segments, tr?.entries);
      const label = readingModes[view] + (view !== "source" && lang ? "-" + lang : "");
      const filename = item.title.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 60) + "-" + label + "." + format;
      const mime = { md: "text/markdown", srt: "application/x-subrip", vtt: "text/vtt" };
      const title = format === "md" ? "# " + item.title.replace(/[<>]/g, "") + " · " + label + "\n\n" : "";
      return new Response(title + renderRows(rows, view, format), {
        headers: {
          "Content-Type": mime[format] + "; charset=utf-8",
          "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(filename),
        },
      });
    }
    const { filename, markdown } = buildExportMarkdown(item, type, versionId, lang);
    return new Response(markdown, {
      status: 200,
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
      },
    });
  });

  app.get("/api/settings", async (c) => {
    const settings = store.getPublicSettings();
    const capabilities = await detectRuntimeCapabilities(store.getSettings());
    return c.json({
      settings,
      capabilities,
    });
  });

  app.put("/api/settings", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: { code: "BAD_JSON", message: "请求体不是合法 JSON。" } }, 400);
    }
    const parsed = UpdateSettingsSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "配置无效" } },
        400
      );
    }

    try {
      if (changed(c.req.raw)) return c.json(conflict, 409);
      return c.json({ settings: store.updateSettings(parsed.data) });
    } catch (err) {
      const message = err instanceof SettingsConflict ? err.message : "暂时无法保存，请稍后重试。";
      return c.json({ error: { code: "SETTINGS_BUSY", message } }, 409);
    }
  });

  app.post("/api/settings/credentials", async (c) => {
    const parsed = z
      .object({
        task: z.enum(ENGINE_TASKS),
        action: z.enum(["remember", "unlock", "forget"]),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json({ error: { code: "VALIDATION_ERROR", message: "请检查凭据操作。" } }, 400);
    try {
      if (changed(c.req.raw)) return c.json(conflict, 409);
      return c.json({ settings: await store.changeCredential(parsed.data.task, parsed.data.action) });
    } catch {
      return c.json(
        { error: { code: "VAULT_ERROR", message: "无法操作系统密钥库，请检查授权和已保存连接。" } },
        409
      );
    }
  });

  app.post("/api/settings/test", async (c) => {
    const parsed = UpdateSettingsSchema.extend({
      task: z.enum(ENGINE_TASKS).default("llm"),
      list: z.boolean().default(false),
      sample: z.string().max(440000).optional(),
    }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: { code: "VALIDATION_ERROR", message: "请检查引擎设置。" } }, 400);
    }
    const { task, list, sample, ...patch } = parsed.data;
    if (changed(c.req.raw)) return c.json(conflict, 409);
    const result = await probeModel(store.settingsWith(patch), task, list, sample);
    return c.json(result);
  });

  if (clientDistDir && existsSync(clientDistDir)) {
    const distRoot = resolve(clientDistDir);
    const indexHtml = join(distRoot, "index.html");
    app.get("*", async (c) => {
      const reqPath = c.req.path === "/" ? "/index.html" : c.req.path;
      const safeRel = reqPath.replace(/^\/+/, "");
      const candidate = resolve(distRoot, safeRel);
      const insideRoot = candidate === distRoot || candidate.startsWith(distRoot + sep);
      const target =
        insideRoot && existsSync(candidate) && statSync(candidate).isFile() ? candidate : indexHtml;

      if (!existsSync(target)) return c.text("Client build missing", 404);
      const mime = MIME_BY_EXT[extname(target)] ?? "application/octet-stream";
      return new Response(Bun.file(target), {
        status: 200,
        headers: { "Content-Type": mime },
      });
    });
  }

  return { app, store, bus, orchestrator };
}
