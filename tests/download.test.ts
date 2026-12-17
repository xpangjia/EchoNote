import { expect, test, spyOn } from "bun:test";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createApp } from "../server/app";
import { EchoNoteStore } from "../server/db/store";
import { library } from "../scripts/library";

const tools = test.skipIf(!Bun.which("ffmpeg") || !Bun.which("ffprobe"));

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), "echonote-download-"));
  const db = join(dir, "library", "echonote.db");
  const store = new EchoNoteStore(db);
  const { app } = createApp({ store, autoStartPipeline: false });
  const path = join(dir, "fixture.mp4");
  return {
    dir, db, path, store, app,
    generate() {
      const result = Bun.spawnSync([
        "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=duration=1",
        "-f", "lavfi", "-i", "color=size=64x32:duration=1", "-c:v", "mpeg4", path,
      ]);
      expect(result.exitCode).toBe(0);
    },
    async upload(keep: boolean) {
      const res = await app.request("/api/local-media?name=" + encodeURIComponent("城市.mp4"), {
        method: "POST", body: Bun.file(path),
        headers: keep ? { "X-EchoNote-Keep-Video": "1" } : {},
      });
      expect(res.status).toBe(201);
      return (await res.json()).item;
    },
    prepare(id: string, kind: string, headers: HeadersInit = {}) {
      return app.request("/api/items/" + id + "/download/" + kind, { method: "POST", headers });
    },
    [Symbol.dispose]() {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

tools("本地视频默认只保留音轨。选择保留时可下载原件，单独清理副本后音轨仍可用", async () => {
  using ctx = sandbox();
  ctx.generate();
  const first = await ctx.upload(false);
  expect(first.localVideoBytes).toBeUndefined();
  expect((await ctx.prepare(first.id, "video")).status).toBe(404);
  const note = await ctx.upload(true);
  expect(note.localVideoBytes).toBe(Bun.file(ctx.path).size);
  const prepare = await ctx.prepare(note.id, "video");
  expect(prepare.status).toBe(200);
  const { url } = await prepare.json();
  const res = await ctx.app.request(url);
  expect(res.headers.get("content-disposition")).toContain(encodeURIComponent("城市") + ".mp4");
  expect(res.headers.get("content-type")).toBe("video/mp4");
  expect(Buffer.from(await res.arrayBuffer())).toEqual(readFileSync(ctx.path));
  const path = "/api/items/" + note.id + "/video-cache";
  expect((await ctx.app.request(path, { method: "DELETE" })).ok).toBe(true);
  expect((await ctx.app.request(url)).status).toBe(404);
  expect((await ctx.prepare(note.id, "video")).status).toBe(404);
  const audio = await ctx.app.request((await (await ctx.prepare(note.id, "audio")).json()).url);
  expect(audio.headers.get("content-type")).toBe("audio/mp4");
  expect((await audio.arrayBuffer()).byteLength).toBeGreaterThan(0);
  expect(existsSync(ctx.path)).toBe(true);
});

tools("带旋转标记的竖屏视频副本随便携备份恢复。拒绝链接替换，删笔记仅移除资料库副本", async () => {
  using ctx = sandbox();
  ctx.generate();
  const portrait = join(ctx.dir, "portrait.mp4");
  const rotate = Bun.spawnSync([
    "ffmpeg", "-v", "error", "-display_rotation", "90", "-i", ctx.path, "-codec", "copy", portrait,
  ]);
  if (rotate.exitCode !== 0) {
    const legacy = Bun.spawnSync([
      "ffmpeg", "-v", "error", "-i", ctx.path, "-codec", "copy", "-metadata:s:v:0", "rotate=90", portrait,
    ]);
    expect(legacy.exitCode).toBe(0);
  }
  copyFileSync(portrait, ctx.path);
  const note = await ctx.upload(true);
  expect(note.localVideoBytes).toBe(Bun.file(portrait).size);
  const source = join(ctx.dir, "library");
  const backup = join(ctx.dir, "archive");
  const restored = join(ctx.dir, "restored");
  const manifest = library(["backup", source, backup]);
  expect(manifest.files.length).toBe(3);
  library(["restore", backup, restored]);
  const next = new EchoNoteStore(join(restored, "echonote.db"));
  try {
    expect(next.getItemDetail(note.id)?.localVideoBytes).toBe(Bun.file(ctx.path).size);
    expect(next.deleteItem(note.id)).toBe(true);
    expect(existsSync(join(next.audioRoot, note.id))).toBe(false);
  } finally {
    next.close();
  }
  const video = join(source, manifest.files.find((file) => file.path.endsWith(".mp4"))!.path);
  unlinkSync(video);
  symlinkSync(ctx.path, video);
  expect((await ctx.prepare(note.id, "video")).status).toBe(404);
  expect(() => library(["backup", source, join(ctx.dir, "bad")])).toThrow();
  ctx.store.deleteItem(note.id);
  expect(existsSync(ctx.path)).toBe(true);
});

test("禁止传入任意下载地址、跨站请求或失效的授权。纯字幕笔记没有媒体", async () => {
  using ctx = sandbox();
  const item = ctx.store.importSubtitles("例子", [{ seq: 1, startMs: 0, endMs: 1000, text: "示例" }], "zh");
  expect((await ctx.prepare(item.id, "video")).status).toBe(404);
  expect((await ctx.prepare(item.id, "audio")).status).toBe(404);
  expect((await ctx.prepare(item.id, "other")).status).toBe(400);
  const bad = ctx.store.createItem({ platform: "youtube", sourceUrl: "https://example.org/", externalId: null });
  expect((await ctx.prepare(bad.id, "video", { Origin: "https://example.org" })).status).toBe(403);
  expect((await ctx.prepare(bad.id, "video", { "X-EchoNote-Revision": "old" })).status).toBe(409);
  expect((await ctx.prepare(bad.id, "video")).status).toBe(400);
});

tools("YouTube 和 B 站的纯字幕笔记按需下载，临时链接一次有效，默认不用登录态", async () => {
  using ctx = sandbox();
  ctx.generate();
  const original = Bun.spawn;
  const calls: string[][] = [];
  const tools = { spawn: original };
  const spawn = spyOn(Bun, "spawn").mockImplementation(((cmd: string[], options: object) => {
    if (cmd[0] !== "yt-dlp") return tools.spawn(cmd, options);
    calls.push(cmd);
    const target = cmd[cmd.indexOf("-o") + 1]!;
    if (cmd.includes("-x")) {
      const audio = target.replace("%(ext)s", "m4a");
      return original(["ffmpeg", "-v", "error", "-i", ctx.path, "-vn", "-c:a", "copy", audio], options);
    }
    copyFileSync(ctx.path, target.replace("%(ext)s", "mp4"));
    return original([process.execPath, "-e", "process.exit(0)"], options);
  }) as typeof Bun.spawn);
  try {
    for (const [platform, sourceUrl] of [
      ["youtube", "https://www.youtube.com/watch?v=example1234"],
      ["bilibili", "https://www.bilibili.com/video/BV1a12345678"],
    ] as const) {
      const { id } = ctx.store.createItem({ platform, sourceUrl, externalId: null });
      ctx.store.updateMetadata(id, { transcriptSource: "subtitle" });
      for (const kind of ["audio", "video"]) {
        const response = await ctx.prepare(id, kind);
        expect(response.status).toBe(200);
        const { url } = await response.json();
        const res = await ctx.app.request(url);
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toBe(kind + "/mp4");
        expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(100);
        expect((await ctx.app.request(url)).status).toBe(404);
        expect(ctx.store.getItemDetail(id)?.localAudioPath).toBe(null);
      }
    }
    expect(calls).toHaveLength(4);
    for (const args of calls) {
      expect(args).toContain("--ignore-config");
      expect(args).toContain("--no-playlist");
      expect(args).toContain("--max-filesize");
      expect(args).not.toContain("--cookies-from-browser");
      expect(existsSync(dirname(args[args.indexOf("-o") + 1]!))).toBe(false);
    }
  } finally {
    spawn.mockRestore();
  }
});

test("按需下载遵守浏览器授权变更和平台限流，失败或取消后释放临时目录", async () => {
  using ctx = sandbox();
  const sourceUrl = "https://www.youtube.com/watch?v=example1234";
  const { id } = ctx.store.createItem({ platform: "youtube", sourceUrl, externalId: "example1234" });
  ctx.store.updateSettings({ cookiesBrowser: "chrome" });
  const command = Bun.spawn;
  const calls: string[][] = [];
  const spawn = spyOn(Bun, "spawn").mockImplementation(((args: string[], options: object) => {
    calls.push(args);
    const code = calls.length === 1
      ? 'console.error("ERROR: HTTP Error 429: Too Many Requests");process.exit(1)'
      : "setTimeout(()=>{},10000)";
    return command([process.execPath, "-e", code], options);
  }) as typeof Bun.spawn);
  try {
    expect((await ctx.prepare(id, "audio", { "X-EchoNote-Browser": "firefox" })).status).toBe(409);
    expect(calls).toHaveLength(0);
    const limited = await ctx.prepare(id, "audio");
    expect(limited.status).toBe(502);
    expect((await limited.json()).error.message).toContain("429");
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toContain("--cookies-from-browser");
    expect(calls[0]?.[calls[0]!.indexOf("--retries") + 1]).toBe("0");
    const controller = new AbortController();
    const request = ctx.app.request("/api/items/" + id + "/download/video", {
      method: "POST", headers: { "X-EchoNote-Browser": "chrome" }, signal: controller.signal,
    });
    await Bun.sleep(30);
    controller.abort();
    expect((await request).status).toBe(502);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.[calls[1]!.indexOf("--cookies-from-browser") + 1]).toBe("chrome");
    for (const args of calls) expect(existsSync(dirname(args[args.indexOf("-o") + 1]!))).toBe(false);
  } finally {
    spawn.mockRestore();
  }
});

tools("视频号预览可补入本地视频且保留分享页，仅接受第一次附件，不误清理唯一音轨", async () => {
  using ctx = sandbox();
  ctx.generate();
  const sourceUrl = "https://weixin.qq.com/sph/Example123";
  const { id } = ctx.store.createItem({ title: "生活片段", platform: "wechat", externalId: "Example123", sourceUrl });
  ctx.store.transitionStage(id, "resolving", 0, "");
  ctx.store.updateMetadata(id, { resolverStrategy: "wechat_preview" });
  ctx.store.transitionStage(id, "awaiting_media", 100, "");
  expect((await ctx.prepare(id, "video")).status).toBe(404);
  expect((await ctx.prepare(id, "audio")).status).toBe(404);
  const attach = (itemId: string) => ctx.app.request("/api/local-media?name=clip.mp4&itemId=" + itemId, {
    method: "POST", body: Bun.file(ctx.path), headers: { "X-EchoNote-Keep-Video": "1" },
  });
  expect((await attach("missing")).status).toBe(409);
  expect((await attach(id)).status).toBe(201);
  expect((await attach(id)).status).toBe(409);
  expect(ctx.store.listItems()).toHaveLength(1);
  ctx.store.saveMediaChunk(id, [{ startMs: 0, endMs: 1000, text: "声音" }], 1);
  ctx.store.transitionStage(id, "ready", 100, "");
  expect(ctx.store.getItemDetail(id)).toMatchObject({
    sourceUrl, title: "生活片段", resolverStrategy: "wechat_preview", hasAudio: true,
  });
  expect(ctx.store.clearAudioCache(id)).toBe(false);
  for (const kind of ["audio", "video"]) {
    const res = await ctx.app.request((await (await ctx.prepare(id, kind)).json()).url);
    expect(res.status).toBe(200);
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(100);
  }
});

tools("视频号及已有微博、抖音笔记可从受信媒体取视频或分离音轨，拒绝跨域和无画面的假视频", async () => {
  using ctx = sandbox();
  ctx.generate();
  const network: { fetch: (input: RequestInfo | URL, options?: RequestInit) => Promise<Response> } = globalThis;
  const upstream = spyOn(network, "fetch").mockImplementation(async (_url, init) => {
    expect(init?.redirect).toBe("error");
    return new Response(Bun.file(ctx.path), { headers: { "Content-Type": "video/mp4" } });
  });
  try {
    for (const [platform, host] of [
      ["wechat", "finder.video.qq.com"], ["douyin", "media.douyinvod.com"], ["weibo", "media.weibocdn.com"],
    ] as const) {
      const { id } = ctx.store.createItem({ platform, sourceUrl: "", externalId: null });
      ctx.store.updateMetadata(id, {
        audioUrl: "https://" + host + "/clip.mp4", resolverStrategy: platform === "wechat" ? "wechat_video" : null,
      });
      for (const kind of ["audio", "video"]) {
        const prepared = await ctx.prepare(id, kind);
        expect(prepared.status).toBe(200);
        const { url } = await prepared.json();
        expect((await ctx.prepare(id, kind)).status).toBe(409);
        const res = await ctx.app.request(url);
        expect(res.headers.get("content-type")).toBe(kind + "/mp4");
        const content = Buffer.from(await res.arrayBuffer());
        if (kind === "video") expect(content).toEqual(readFileSync(ctx.path));
        else expect(content).not.toEqual(readFileSync(ctx.path));
      }
      ctx.store.updateMetadata(id, { audioUrl: "https://" + host + ".example.org/clip.mp4" });
      expect((await ctx.prepare(id, "video")).status).toBe(502);
    }
    expect(upstream).toHaveBeenCalledTimes(6);
    const { id } = ctx.store.createItem({ platform: "wechat", sourceUrl: "", externalId: null });
    ctx.store.updateMetadata(id, { audioUrl: "https://finder.video.qq.com/clip.mp4", resolverStrategy: "wechat_video" });
    const audio = join(ctx.dir, "sound.m4a");
    expect(Bun.spawnSync(["ffmpeg", "-v", "error", "-i", ctx.path, "-vn", "-c:a", "copy", audio]).exitCode).toBe(0);
    copyFileSync(audio, ctx.path);
    expect((await ctx.prepare(id, "video")).status).toBe(404);
    expect((await ctx.upload(true)).localVideoBytes).toBeUndefined();
  } finally {
    upstream.mockRestore();
  }
});

tools("小宇宙只提供音频，旧版 .m4a 缓存中的 MP3 也按实际格式下载", async () => {
  using ctx = sandbox();
  ctx.generate();
  const audio = join(ctx.dir, "sound.mp3");
  expect(Bun.spawnSync(["ffmpeg", "-v", "error", "-i", ctx.path, "-vn", audio]).exitCode).toBe(0);
  const { id } = ctx.store.createItem({ platform: "xiaoyuzhou", sourceUrl: "", externalId: null });
  ctx.store.updateMetadata(id, { audioUrl: "https://media.xyzcdn.net/sound.mp3" });
  const network: { fetch: (input: RequestInfo | URL, options?: RequestInit) => Promise<Response> } = globalThis;
  const upstream = spyOn(network, "fetch").mockResolvedValue(new Response(Bun.file(audio), {
    headers: { "Content-Type": "audio/mpeg" },
  }));
  try {
    for (const cached of [false, true]) {
      if (cached) {
        const localAudioPath = join(ctx.store.audioRoot, id, "source.m4a");
        await Bun.write(localAudioPath, Bun.file(audio));
        ctx.store.updateMetadata(id, { localAudioPath });
      }
      expect((await ctx.prepare(id, "video")).status).toBe(404);
      const { url } = await (await ctx.prepare(id, "audio")).json();
      const res = await ctx.app.request(url);
      expect(res.headers.get("content-type")).toBe("audio/mpeg");
      expect(res.headers.get("content-disposition")).toEndWith(".mp3");
      expect(Buffer.from(await res.arrayBuffer())).toEqual(readFileSync(audio));
    }
    expect(upstream).toHaveBeenCalledTimes(1);
  } finally {
    upstream.mockRestore();
  }
});
