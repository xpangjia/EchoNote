import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  downloadAudioToLocal,
  MediaResolveError,
  resolveMediaMetadata,
} from "../server/adapters/platforms/resolver";
import { createApp } from "../server/app";
import { EchoNoteStore } from "../server/db/store";

const url = "https://www.youtube.com/watch?v=example1234";
const caption = { ext: "vtt", url: "https://www.youtube.com/api/timedtext?lang=en" };
const sample = {
  title: "手工字幕示例",
  uploader: "作者",
  duration: 72,
  thumbnail: "https://example.org/cover",
  url: "https://example.org/audio",
  webpage_url: url,
  language: "en",
  subtitles: { en: [caption] },
};
const vtt = "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nA brief greeting.";
const challenge = `WARNING: No title found
ERROR: [youtube] example1234: Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies for the authentication.`;
const processes: {
  spawn(cmd: string[], opts: { stdout: "pipe"; stderr: "pipe"; stdin?: Uint8Array }): unknown;
} = Bun;
let restoreSpawn: (() => void) | undefined;
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "echonote-youtube-"));
});

function fakeYtDlp(stderr: string, metadata = "") {
  restoreSpawn?.();
  const proc = spyOn(processes, "spawn");
  restoreSpawn = () => proc.mockRestore();
  return proc.mockImplementation((cmd) => {
    expect(cmd[0]).toBe("yt-dlp");
    if (!stderr && cmd.includes("--write-subs") && !cmd.includes("--simulate")) {
      writeFileSync(cmd[cmd.indexOf("-o") + 1]!.replace("%(ext)s", "en.vtt"), vtt);
    }
    if (!stderr && cmd.includes("-x")) {
      const outIdx = cmd.indexOf("-o");
      const outTemplate = outIdx >= 0 ? cmd[outIdx + 1] : undefined;
      if (outTemplate) {
        writeFileSync(outTemplate.replace("%(ext)s", "m4a"), "fake-audio");
      }
    }
    return {
      stdout: new Response(cmd.includes("--dump-single-json") ? metadata : "").body!,
      stderr: new Response(stderr).body!,
      exited: Promise.resolve(stderr ? 1 : 0),
    };
  });
}

function jsRuntimesOf(cmd: string[]): string[] {
  const runtimes: string[] = [];
  for (let i = 0; i < cmd.length; i += 1) {
    const arg = cmd[i];
    if (arg === "--js-runtimes" && i + 1 < cmd.length) {
      runtimes.push(cmd[i + 1]!);
      i += 1;
    } else if (arg?.startsWith("--js-runtimes=")) {
      runtimes.push(arg.slice("--js-runtimes=".length));
    }
  }
  return runtimes;
}

async function captureError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error("Expected promise to reject");
}

afterEach(() => {
  restoreSpawn?.();
  restoreSpawn = undefined;
  rmSync(dir, { recursive: true, force: true });
});

test("YouTube 人机验证单独提示，默认不读取浏览器也不自动重试", async () => {
  const proc = fakeYtDlp(challenge);
  await expect(resolveMediaMetadata("youtube", url, dir, " ")).rejects.toMatchObject({
    code: "YOUTUBE_VERIFICATION_REQUIRED",
    message: expect.stringMatching(/YouTube.*人机验证.*引擎设置.*重新运行/),
  });
  expect(proc).toHaveBeenCalledTimes(1);
  expect(proc.mock.calls[0]?.[0]).not.toContain("--cookies-from-browser");
});

test("读取 YouTube 视频信息时要求验证，补字幕恢复原笔记且不再访问平台", async () => {
  const proc = fakeYtDlp(challenge);
  const store = new EchoNoteStore(join(dir, "test.db"));
  try {
    const { app, orchestrator } = createApp({ store });
    const created = await app.request("/api/items", { method: "POST", body: JSON.stringify({ input: url }) });
    const { item } = await created.json();
    const timeout = AbortSignal.timeout(2000);
    while (orchestrator.isRunning(item.id)) {
      timeout.throwIfAborted();
      await Bun.sleep(5);
    }
    const blocked = store.getItemDetail(item.id)!;
    expect(blocked.importFailures[0]).toMatchObject({
      step: "读取视频信息",
      code: "YOUTUBE_VERIFICATION_REQUIRED",
    });
    const attach = () => app.request("/api/subtitles?name=local.vtt&itemId=" + item.id, {
      method: "POST", body: vtt,
    });
    expect((await attach()).status).toBe(200);
    expect((await attach()).status).toBe(409);
    expect(store.getItemDetail(item.id)).toMatchObject({
      id: item.id,
      sourceUrl: url,
      stage: "ready",
      importFailures: blocked.importFailures,
      hasAudio: false,
      resolverStrategy: "local_subtitle",
      segments: [{ text: "A brief greeting." }],
    });
    expect(store.listItems()).toHaveLength(1);
    expect(proc).toHaveBeenCalledTimes(1);
  } finally {
    store.close();
  }
});

test("已选择浏览器后音轨仍被拦截，提示检查登录状态", async () => {
  const proc = fakeYtDlp(challenge.replace("you’re", "you're"));
  await expect(downloadAudioToLocal("youtube", url, null, dir, "chrome")).rejects.toMatchObject({
    code: "YOUTUBE_VERIFICATION_REQUIRED",
    message: expect.stringMatching(/已选择.*登录.*重新运行/),
  });
  expect(proc.mock.calls[0]?.[0].slice(-3)).toEqual(["--cookies-from-browser", "chrome", url]);
});

test("导入失败后保存浏览器设置，重新运行同一条笔记时使用新设置", async () => {
  const proc = fakeYtDlp(challenge);
  const store = new EchoNoteStore(join(dir, "test.db"));
  const { app, orchestrator } = createApp({ store });
  try {
    const created = await app.request("/api/items", { method: "POST", body: JSON.stringify({ input: url }) });
    expect(created.status).toBe(201);
    const { item } = await created.json();
    const path = `/api/items/${item.id}`;
    async function result() {
      const timeout = AbortSignal.timeout(2000);
      while (orchestrator.isRunning(item.id)) {
        timeout.throwIfAborted();
        await Bun.sleep(5);
      }
      return (await (await app.request(path)).json()).item;
    }
    expect(await result()).toMatchObject({
      stage: "failed",
      errorCode: "YOUTUBE_VERIFICATION_REQUIRED",
      errorMessage: expect.stringContaining("引擎设置"),
    });
    const saved = await app.request("/api/settings", {
      method: "PUT",
      body: JSON.stringify({ cookiesBrowser: "chrome" }),
    });
    expect(saved.status).toBe(200);
    const retry = await app.request(`${path}/retry`, { method: "POST", body: "{}" });
    expect(retry.status).toBe(200);
    expect(await result()).toMatchObject({
      stage: "failed",
      errorCode: "YOUTUBE_VERIFICATION_REQUIRED",
      errorMessage: expect.stringContaining("已选择"),
    });
    expect(proc.mock.calls[1]?.[0].slice(-3)).toEqual(["--cookies-from-browser", "chrome", url]);
  } finally {
    store.close();
  }
});

test("普通解析失败保留原错误码，不提示人机验证", async () => {
  fakeYtDlp("ERROR: [youtube] Video unavailable");
  await expect(resolveMediaMetadata("youtube", url, dir)).rejects.toMatchObject({
    code: "YOUTUBE_RESOLVE_FAILED",
    message: expect.stringContaining("Video unavailable"),
  });
});

test("无可用字幕时保留音轨，不再请求字幕或重新解析", async () => {
  const proc = fakeYtDlp(
    "",
    JSON.stringify({
      title: "公开样片",
      subtitles: { live_chat: [caption] },
      automatic_captions: { zh: [{ ...caption, url: caption.url + "&tlang=zh" }] },
      formats: [{ acodec: "aac", vcodec: "none", url: "https://example.com/audio" }],
    })
  );
  const media = await resolveMediaMetadata("youtube", url, dir, " chrome ");
  expect(media.title).toBe("公开样片");
  expect(media.resolverStrategy).toBe("youtube_ytdlp_audio");
  expect(media.audioUrl).toBe("https://example.com/audio");
  expect(proc).toHaveBeenCalledTimes(1);
  expect(proc.mock.calls[0]?.[0].slice(-3)).toEqual(["--cookies-from-browser", "chrome", url]);
});

test("YouTube 只下载一份原文字幕，复用元数据并沿用用户选择的浏览器", async () => {
  const automatic = { ...caption, url: caption.url + "&kind=asr" };
  for (const manual of [true, false]) {
    const proc = fakeYtDlp(
      "",
      JSON.stringify({
        ...sample,
        subtitles: manual ? { "en-US": [caption] } : {},
        automatic_captions: {
          "zh-Hans": [{ ...caption, url: caption.url + "&tlang=zh-Hans" }],
          "en-orig": [automatic],
        },
      })
    );
    const media = await resolveMediaMetadata("youtube", url, dir, "chrome");
    expect(media.subtitleSegments?.[0]?.text).toBe("A brief greeting.");
    expect(proc).toHaveBeenCalledTimes(2);
    for (const [cmd] of proc.mock.calls) {
      expect(cmd[cmd.indexOf("--cookies-from-browser") + 1]).toBe("chrome");
      expect(cmd[cmd.indexOf("--retries") + 1]).toBe("0");
    }
    const [cmd, options] = proc.mock.calls[1]!;
    expect(cmd).not.toContain(url);
    expect(cmd).toContain("--load-info-json");
    expect(cmd[cmd.indexOf("--sub-langs") + 1]).toBe(manual ? "en-US" : "en-orig");
    const info = JSON.parse(new TextDecoder().decode(options.stdin));
    expect(info.webpage_url).toBeUndefined();
    expect(info.subtitles).toEqual(manual ? { "en-US": [caption] } : { "en-orig": [automatic] });
    expect(readdirSync(dir)).toEqual([]);
  }
});

test("B 站在信息解析时直接读取内嵌 SRT，不下载弹幕或音轨", async () => {
  const proc = fakeYtDlp(
    "",
    JSON.stringify({
      title: "示例",
      subtitles: {
        danmaku: [{ ext: "xml", url: "https://example.org/comments" }],
        "ai-zh": [{ ext: "srt", data: "1\n00:00:00,000 --> 00:00:02,000\n示例字幕。" }],
      },
    })
  );
  const media = await resolveMediaMetadata("bilibili", "https://www.bilibili.com/video/BV1xx411c7mD", dir);
  expect(media.subtitleSegments?.[0]?.text).toBe("示例字幕。");
  expect(media.sourceLanguage).toBe("zh");
  expect(proc).toHaveBeenCalledTimes(1);
  expect(proc.mock.calls[0]?.[0]).toContain("--write-subs");
  expect(proc.mock.calls[0]?.[0]).toContain("--simulate");
});

test("中文地区字幕沿用中文精校和翻译语言标识", async () => {
  for (const [platform, language, lang] of [
    ["youtube", "zh-Hans", "zh-Hans"],
    ["bilibili", "zh", "ai-zh"],
  ] as const) {
    const proc = fakeYtDlp("", JSON.stringify({ language, subtitles: { [lang]: [caption] } }));
    const media = await resolveMediaMetadata(platform, url, dir);
    expect(media.sourceLanguage).toBe("zh");
    const cmd = proc.mock.calls[1]![0];
    expect(cmd[cmd.indexOf("--sub-langs") + 1]).toBe(lang);
  }
});

test("YouTube 元数据、字幕与音轨下载都启用 JS 运行时且元数据保留警告，非 YouTube 平台不传", async () => {
  const metadata = JSON.stringify({
    title: "测试视频",
    subtitles: { en: [caption] },
    formats: [{ acodec: "aac", vcodec: "none", url: "https://example.com/audio" }],
  });
  const proc = fakeYtDlp("", metadata);

  await resolveMediaMetadata("youtube", url, dir);
  await downloadAudioToLocal("youtube", url, null, dir);

  const youtubeCalls = proc.mock.calls.map(([cmd]) => cmd);
  const metadataCmd = youtubeCalls.find((cmd) => cmd.includes("--dump-single-json"));
  const subtitleCmd = youtubeCalls.find((cmd) => cmd.includes("--write-subs"));
  const downloadCmd = youtubeCalls.find((cmd) => cmd.includes("-x"));

  expect(metadataCmd).toBeDefined();
  expect(subtitleCmd).toBeDefined();
  expect(downloadCmd).toBeDefined();
  expect(metadataCmd).not.toContain("--no-warnings");

  const expectedRuntimes = ["node", "quickjs", `bun:${process.execPath}`];
  for (const cmd of [metadataCmd!, subtitleCmd!, downloadCmd!]) {
    expect(jsRuntimesOf(cmd)).toEqual(expect.arrayContaining(expectedRuntimes));
  }

  proc.mockClear();
  const bilibiliDir = join(dir, "bilibili");
  const bilibiliUrl = "https://www.bilibili.com/video/BV1xx411c7mD";

  await resolveMediaMetadata("bilibili", bilibiliUrl, bilibiliDir);
  await downloadAudioToLocal("bilibili", bilibiliUrl, null, bilibiliDir);

  const bilibiliCalls = proc.mock.calls.map(([cmd]) => cmd);
  expect(bilibiliCalls.some((cmd) => cmd.includes("--dump-single-json"))).toBe(true);
  expect(bilibiliCalls.some((cmd) => cmd.includes("--write-subs"))).toBe(true);
  expect(bilibiliCalls.some((cmd) => cmd.includes("-x"))).toBe(true);
  for (const cmd of bilibiliCalls) {
    expect(cmd.some((arg) => arg === "--js-runtimes" || arg.startsWith("--js-runtimes="))).toBe(false);
  }
});

test("YouTube 缺少 JS 运行时导致格式不可用时，返回明确错误码与运行时提示", async () => {
  const cases = [
    `WARNING: [youtube] No supported JavaScript runtime could be found. Only deno is enabled by default.
ERROR: [youtube] example1234: Requested format is not available. Use --list-formats for a list of available formats`,
    `WARNING: [youtube] example1234: n challenge solving failed: Some formats may be missing.
ERROR: [youtube] example1234: Requested format is not available. Use --list-formats for a list of available formats`,
  ];

  for (const stderr of cases) {
    fakeYtDlp(stderr);
    for (const err of [
      await captureError(resolveMediaMetadata("youtube", url, dir, "chrome")),
      await captureError(downloadAudioToLocal("youtube", url, null, dir, "chrome")),
    ]) {
      expect(err).toBeInstanceOf(MediaResolveError);
      expect(err).toMatchObject({ code: "YOUTUBE_JS_RUNTIME_REQUIRED" });
      const message = (err as MediaResolveError).message;
      expect(message).toMatch(/javascript|js/i);
      expect(message).toMatch(/运行时|运行环境/);
      expect(message).not.toMatch(/浏览器\s*cookie|引擎设置/i);
    }
  }
});

test("同时出现 JS 运行时警告与人机验证错误时，仍优先返回 YOUTUBE_VERIFICATION_REQUIRED", async () => {
  fakeYtDlp(`WARNING: [youtube] No supported JavaScript runtime could be found. Only deno is enabled by default.
ERROR: [youtube] example1234: Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies for the authentication.`);

  for (const err of [
    await captureError(resolveMediaMetadata("youtube", url, dir)),
    await captureError(downloadAudioToLocal("youtube", url, null, dir, "chrome")),
  ]) {
    expect(err).toBeInstanceOf(MediaResolveError);
    expect(err).toMatchObject({ code: "YOUTUBE_VERIFICATION_REQUIRED" });
  }
});

test("普通失败前存在 WARNING 行时，元数据解析与音轨下载都保留真正的 ERROR 信息", async () => {
  fakeYtDlp(`WARNING: [youtube] Falling back to generic extractor
WARNING: [youtube] Some formats may be missing
ERROR: [youtube] example1234: Video unavailable`);

  const metadataErr = await captureError(resolveMediaMetadata("youtube", url, dir));
  expect(metadataErr).toBeInstanceOf(MediaResolveError);
  expect(metadataErr).toMatchObject({
    code: "YOUTUBE_RESOLVE_FAILED",
    message: expect.stringContaining("Video unavailable"),
  });

  fakeYtDlp(`WARNING: [youtube] Falling back to generic extractor
WARNING: [youtube] Some formats may be missing
ERROR: unable to download video data: HTTP Error 403: Forbidden`);

  const downloadErr = await captureError(downloadAudioToLocal("youtube", url, null, dir));
  expect(downloadErr).toBeInstanceOf(MediaResolveError);
  expect(downloadErr).toMatchObject({
    code: "AUDIO_DOWNLOAD_FAILED",
    message: expect.stringContaining("HTTP Error 403: Forbidden"),
  });
});

function fakeSubtitleStep(stderr: string, exitCode = 1, vtt?: string) {
  const proc = fakeYtDlp("");
  return proc.mockImplementation((cmd) => {
    const subtitle = cmd.includes("--write-subs");
    if (subtitle && vtt) {
      writeFileSync(cmd[cmd.indexOf("-o") + 1]!.replace("%(ext)s", "en.vtt"), vtt);
    }
    return {
      stdout: new Response(subtitle ? "" : JSON.stringify(sample)).body!,
      stderr: new Response(subtitle ? stderr : "").body!,
      exited: Promise.resolve(subtitle ? exitCode : 0),
    };
  });
}

for (const [code, stderr] of [
  ["YOUTUBE_VERIFICATION_REQUIRED", challenge],
  [
    "YOUTUBE_RATE_LIMITED",
    "WARNING: Unable to download video subtitles for 'en': HTTP Error 429: Too Many Requests",
  ],
] as const)
  test(`YouTube 字幕 ${code} 时保留标题与原错误并停止后续下载`, async () => {
    const proc = fakeSubtitleStep(stderr);
    const store = new EchoNoteStore(join(dir, "test.db"));
    try {
      const { app, orchestrator } = createApp({ store });
      const res = await app.request("/api/items", { method: "POST", body: JSON.stringify({ input: url }) });
      const { item } = await res.json();
      const timeout = AbortSignal.timeout(2000);
      while (orchestrator.isRunning(item.id)) {
        timeout.throwIfAborted();
        await Bun.sleep(5);
      }
      expect(store.getItemDetail(item.id)).toMatchObject({
        stage: "failed",
        title: sample.title,
        author: sample.uploader,
        durationSec: sample.duration,
        coverUrl: null,
        audioUrl: null,
        errorCode: code,
        errorMessage: expect.stringMatching(code === "YOUTUBE_RATE_LIMITED" ? /字幕.*429/ : /字幕.*人机验证/),
      });
      expect(proc.mock.calls.some(([cmd]) => cmd.includes("-x"))).toBe(false);
      expect(proc).toHaveBeenCalledTimes(2);
    } finally {
      store.close();
    }
  });

test("YouTube 元数据、字幕与音轨均提示限流并停止请求", async () => {
  const stderr = "WARNING: No supported JavaScript runtime\nERROR: HTTP Error 429: Too Many Requests";
  const proc = fakeYtDlp(stderr);
  await expect(resolveMediaMetadata("youtube", url, dir)).rejects.toMatchObject({
    code: "YOUTUBE_RATE_LIMITED",
    message: expect.stringMatching(/视频信息.*429/),
  });
  expect(proc).toHaveBeenCalledTimes(1);
  await expect(downloadAudioToLocal("youtube", url, null, dir)).rejects.toMatchObject({
    code: "YOUTUBE_RATE_LIMITED",
    message: expect.stringMatching(/音轨.*429/),
  });
  for (const exitCode of [0, 1]) {
    fakeSubtitleStep("WARNING: unable to download subtitles: HTTP Error 429: Too Many Requests", exitCode);
    await expect(resolveMediaMetadata("youtube", url, dir)).rejects.toMatchObject({
      code: "YOUTUBE_RATE_LIMITED",
      message: expect.stringMatching(/字幕.*429/),
    });
  }
});

test("YouTube 字幕步骤区分依赖缺失、拒绝访问、一般下载错误并隐藏原始参数", async () => {
  for (const [stderr, code] of [
    ["WARNING: No supported JavaScript runtime could be found", "YOUTUBE_JS_RUNTIME_REQUIRED"],
    ["ERROR: ffprobe and ffmpeg not found. Please install", "FFMPEG_NOT_FOUND"],
    ["ERROR: HTTP Error 403: Forbidden", "YOUTUBE_ACCESS_DENIED"],
    ["ERROR: failed to download subtitles", "YOUTUBE_SUBTITLE_FAILED"],
  ]) {
    fakeSubtitleStep(stderr + " https://example.org/?sensitive=abcd");
    const err = await captureError(resolveMediaMetadata("youtube", url, dir));
    expect(err).toMatchObject({ code });
    expect((err as Error).message).not.toContain("sensitive");
  }
});

test("启动 yt-dlp 失败时提示安装，不展示命令参数", async () => {
  const proc = fakeYtDlp("");
  proc.mockImplementation(() => {
    throw Object.assign(new Error("sensitive"), { code: "ENOENT" });
  });
  for (const err of [
    await captureError(resolveMediaMetadata("youtube", url, dir)),
    await captureError(downloadAudioToLocal("youtube", url, null, dir)),
  ]) {
    expect(err).toMatchObject({ code: "YTDLP_NOT_FOUND" });
    expect((err as Error).message).toMatch(/安装.*yt-dlp/);
    expect((err as Error).message).not.toContain("sensitive");
  }
});

test("YouTube 字幕警告含拒绝访问，即使工具正常退出也停止", async () => {
  fakeSubtitleStep("WARNING: unable to download subtitles: HTTP Error 403: Forbidden", 0);
  await expect(resolveMediaMetadata("youtube", url, dir)).rejects.toMatchObject({
    code: "YOUTUBE_ACCESS_DENIED",
  });
});

test("YouTube 工具明确表示没有匹配字幕时允许转写", async () => {
  fakeSubtitleStep("ERROR: There are no subtitles for the requested languages", 1);
  const media = await resolveMediaMetadata("youtube", url, dir);
  expect(media.resolverStrategy).toBe("youtube_ytdlp_audio");
  expect(media.subtitleSegments).toBeNull();
});

test("字幕工具正常退出但未取得文稿时，保留错误，不串用旧字幕或自动转写", async () => {
  fakeSubtitleStep("", 0, vtt);
  await resolveMediaMetadata("youtube", url, dir);
  for (const warning of ["WARNING: Unable to download video subtitles: HTTP Error 500", ""]) {
    fakeSubtitleStep(warning, 0);
    await expect(resolveMediaMetadata("youtube", url, dir)).rejects.toMatchObject({
      code: "YOUTUBE_SUBTITLE_FAILED",
      step: "获取字幕",
    });
    expect(readdirSync(dir)).toEqual([]);
  }
});

test("YouTube 字幕步骤明确缺少运行时时不继续下载音频", async () => {
  fakeSubtitleStep("WARNING: No supported JavaScript runtime could be found", 0);
  await expect(resolveMediaMetadata("youtube", url, dir)).rejects.toMatchObject({
    code: "YOUTUBE_JS_RUNTIME_REQUIRED",
  });
});

test("单段短片保留字幕，忽略下载器外部配置", async () => {
  const proc = fakeSubtitleStep("", 0, vtt);
  const media = await resolveMediaMetadata("youtube", url, dir);
  expect(media.subtitleSegments).toHaveLength(1);
  expect(proc.mock.calls.every(([cmd]) => cmd.includes("--ignore-config"))).toBe(true);
});

test.skipIf(!Bun.which("yt-dlp"))(
  "真实 yt-dlp 对本机字幕端点只发一次请求，区分成功和 HTTP 429",
  async () => {
    const calls: string[] = [];
    const endpoint = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname;
        calls.push(path);
        return path === "/ok"
          ? new Response(vtt, { headers: { "Content-Type": "text/vtt" } })
          : new Response("Too Many Requests", { status: 429 });
      },
    });
    const spawn = processes.spawn.bind(Bun);
    let path = "/ok";
    const proc = fakeYtDlp("");
    proc.mockImplementation((cmd, options) => {
      if (cmd.includes("--dump-single-json")) {
        const metadata = {
          title: "本机字幕",
          subtitles: { en: [{ url: endpoint.url.origin + path, ext: "vtt" }] },
        };
        return {
          stdout: Response.json(metadata).body!,
          stderr: new Response("").body!,
          exited: Promise.resolve(0),
        };
      }
      expect(cmd).not.toContain(url);
      expect(cmd).toContain("--ignore-config");
      const local = { ...options, env: { ...process.env, NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" } };
      return spawn(cmd, local);
    });
    try {
      const ok = await resolveMediaMetadata("youtube", url, dir);
      expect(ok.subtitleSegments?.[0]?.text).toBe("A brief greeting.");
      path = "/limited";
      await expect(resolveMediaMetadata("youtube", url, dir)).rejects.toMatchObject({
        code: "YOUTUBE_RATE_LIMITED",
        step: "获取字幕",
        metadata: { title: "本机字幕" },
      });
      expect(calls).toEqual(["/ok", "/limited"]);
    } finally {
      endpoint.stop(true);
    }
  },
  20000
);
