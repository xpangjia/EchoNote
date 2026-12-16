import { test, expect } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server/app";
import { EchoNoteStore } from "../server/db/store";
import { importLocalMedia } from "../server/services/local-media";
import { mediaConsent, maxMediaBytes } from "../shared/local-media";

const mediaTest = test.skipIf(!Bun.which("ffmpeg") || !Bun.which("ffprobe"));

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), "echonote-media-"));
  const db = join(dir, "test.db");
  const store = new EchoNoteStore(db);
  store.updateSettings({ whisperModelPath: join(dir, "not-configured.bin") });
  const { app, orchestrator } = createApp({ store });
  return {
    dir,
    store,
    orchestrator,
    app,
    db,
    upload: (name: string, body: BodyInit, headers: HeadersInit = {}) =>
      app.request("/api/local-media?name=" + encodeURIComponent(name), { method: "POST", body, headers }),
    makeFile: (name: string, ...args: string[]) => {
      const path = join(dir, name);
      const res = Bun.spawnSync(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", ...args, path]);
      if (res.exitCode) throw new Error(res.stderr.toString());
      return Bun.file(path);
    },
    [Symbol.dispose]() {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function waitUntil(done: () => boolean) {
  const deadline = Date.now() + 9000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error("等待本机转写超时");
    await Bun.sleep(10);
  }
}

test("本地音轨导入失败时回滚条目和文件目录", () => {
  using ctx = sandbox();
  expect(() => ctx.store.importLocalMedia("失败", join(ctx.dir, "absent"), 10)).toThrow();
  expect(ctx.store.listItems()).toHaveLength(0);
  expect(readdirSync(ctx.store.audioRoot)).toEqual([]);
});

test("本地媒体必须确认具体语音服务，过期授权和空授权不接收文件", async () => {
  using ctx = sandbox();
  const { store } = ctx;
  store.updateSettings({ asrProvider: "openai_compatible", asrBaseUrl: "http://127.0.0.1:9/v1" });
  const old = mediaConsent(store.getSettings());
  store.updateSettings({ asrModel: "another" });
  expect((await ctx.upload("clip.mp3", "x")).status).toBe(409);
  expect((await ctx.upload("clip.mp3", "x", { "X-EchoNote-ASR": old })).status).toBe(409);
  expect(readdirSync(ctx.store.audioRoot)).toEqual([]);
});

mediaTest("拒绝坏文件、格式不符、无音轨、超长和超大媒体，不留文件或笔记", async () => {
  using ctx = sandbox();
  expect((await ctx.upload("../clip.wav", "x")).status).toBe(400);
  expect((await ctx.upload("clip.wav", "x")).status).toBe(400);
  expect((await ctx.upload("playlist.m3u8", "#EXTM3U")).status).toBe(400);
  expect((await ctx.upload("clip.mp3", ctx.makeFile("real.wav", "sine=duration=1"))).status).toBe(400);
  expect(
    (
      await ctx.upload(
        "silent.mp4",
        ctx.makeFile("silent.mp4", "color=size=16x16:duration=1", "-c:v", "mpeg4")
      )
    ).status
  ).toBe(400);
  const long = ctx.makeFile(
    "long.wav",
    "anullsrc=channel_layout=mono:sample_rate=100",
    "-t",
    "21601",
    "-c:a",
    "pcm_u8"
  );
  expect((await ctx.upload("long.wav", long)).status).toBe(413);
  expect((await ctx.upload("clip.wav", "x", { "Content-Length": String(maxMediaBytes + 1) })).status).toBe(
    413
  );
  expect((await ctx.upload("clip.wav", "x", { "Content-Length": "99" })).status).toBe(400);
  expect(ctx.store.listItems()).toHaveLength(0);
  expect(readdirSync(ctx.store.audioRoot)).toEqual([]);
});

mediaTest("写入中取消、磁盘不足和发送中途切换服务都会清理临时目录", async () => {
  using ctx = sandbox();
  const controller = new AbortController();
  const body = new ReadableStream({
    start(c) {
      c.enqueue(new Uint8Array(1000));
    },
  });
  const request = new Request("http://localhost", { method: "POST", body, signal: controller.signal });
  const reject = () => {
    throw new Error("不应提交");
  };
  const importing = importLocalMedia(request, "clip.mp3", ctx.store.audioRoot, reject);
  await Bun.sleep(10);
  controller.abort();
  await expect(importing).rejects.toMatchObject({ code: "IMPORT_CANCELLED" });
  const space = new Request("http://localhost", { method: "POST", body: "test" });
  await expect(
    importLocalMedia(space, "clip.mp3", ctx.store.audioRoot, reject, () => 0)
  ).rejects.toMatchObject({ code: "NO_SPACE" });
  const file = ctx.makeFile("clip.wav", "sine=duration=1");
  const upload = ctx.upload("clip.wav", file);
  ctx.store.updateSettings({ asrProvider: "openai_compatible", asrBaseUrl: "http://127.0.0.1:9/v1" });
  expect((await upload).status).toBe(409);
  expect(ctx.store.listItems()).toHaveLength(0);
  expect(readdirSync(ctx.store.audioRoot)).toEqual([]);
});

mediaTest("未配模型时保留音轨，可播放、下载和删除", async () => {
  using ctx = sandbox();
  const file = ctx.makeFile("clip.wav", "sine=duration=2");
  const res = await ctx.upload("示例.wav", file);
  expect(res.status).toBe(201);
  const [entry] = ctx.store.listItems();
  const id = entry!.id;
  expect(ctx.store.getItemDetail(id)).toMatchObject({
    platform: "local_media",
    title: "示例",
    stage: "failed",
    errorCode: "ASR_SETUP_REQUIRED",
    hasAudio: true,
  });
  const path = "/api/items/" + id;
  const audio = await ctx.app.request(path + "/audio?download=1");
  expect(audio.headers.get("Content-Disposition")).toContain(encodeURIComponent("示例") + ".m4a");
  expect(audio.headers.get("Content-Type")).toBe("audio/mp4");
  expect((await audio.arrayBuffer()).byteLength).toBeGreaterThan(100);
  const range = await ctx.app.request(path + "/audio", { headers: { Range: "bytes=0-9" } });
  expect(range.status).toBe(206);
  expect((await range.arrayBuffer()).byteLength).toBe(10);
  expect((await ctx.app.request(path, { method: "DELETE" })).ok).toBeTrue();
  expect(ctx.store.listItems()).toHaveLength(0);
  expect(readdirSync(ctx.store.audioRoot)).toEqual([]);
});

mediaTest(
  "中途暂停后重启，从上个完整切片恢复，禁止重复、未授权转写",
  async () => {
    using ctx = sandbox();
    let calls = 0;
    const model = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        if (
          new URL(req.url).pathname !== "/v1/audio/transcriptions" ||
          req.headers.get("Authorization") !== "Bearer test-local"
        )
          return new Response(null, { status: 404 });
        const data = await req.formData();
        const file = data.get("file");
        if (!(file instanceof File) || file.type !== "audio/mpeg") return new Response(null, { status: 400 });
        const index = ++calls;
        if (index === 2) await Bun.sleep(500);
        return Response.json({ text: "第" + index + "次" });
      },
    });
    try {
      ctx.store.updateSettings({
        asrProvider: "openai_compatible",
        asrApiKey: "test-local",
        asrBaseUrl: model.url.origin + "/v1",
      });
      const headers = { "X-EchoNote-ASR": mediaConsent(ctx.store.getSettings()) };
      const file = ctx.makeFile("clip.wav", "anullsrc=channel_layout=mono:sample_rate=8000", "-t", "302");
      expect((await ctx.upload("clip.wav", file, headers)).status).toBe(201);
      const id = ctx.store.listItems()[0]!.id;
      const item = "/api/items/" + id;
      await waitUntil(() => calls === 2);
      expect((await ctx.app.request(item + "/cancel", { method: "POST" })).ok).toBeTrue();
      await waitUntil(() => !ctx.orchestrator.isRunning(id));
      expect(ctx.store.getItemDetail(id)).toMatchObject({
        stage: "cancelled",
        transcribedSec: 300,
        segmentCount: 1,
      });
      expect(readdirSync(join(ctx.store.audioRoot, id))).toEqual(["audio.m4a"]);
      const restarted = new EchoNoteStore(ctx.db);
      try {
        restarted.updateSettings({ asrApiKey: "test-local" });
        const { app, orchestrator } = createApp({ store: restarted });
        for (const action of ["/continue", "/retry"]) {
          expect((await app.request(item + action, { method: "POST" })).status).toBe(409);
        }
        expect(calls).toBe(2);
        expect((await app.request(item + "/retry", { method: "POST", headers })).ok).toBeTrue();
        await waitUntil(() => !orchestrator.isRunning(id));
        const result = restarted.getItemDetail(id)!;
        expect(result.stage).toBe("ready");
        expect(result.transcribedSec).toBe(result.durationSec);
        expect(result.segments.map((s) => [s.seq, s.startMs, s.text])).toEqual([
          [1, 0, "第1次"],
          [2, 300000, "第3次"],
        ]);
        expect((await app.request(item + "/continue", { method: "POST", headers })).status).toBe(409);
        expect(calls).toBe(3);
      } finally {
        restarted.close();
      }
    } finally {
      model.stop(true);
    }
  },
  20000
);

mediaTest("转写中删除笔记会停止任务并彻底移除音轨", async () => {
  using ctx = sandbox();
  const model = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch() {
      await Bun.sleep(250);
      return Response.json({ text: "已删除" });
    },
  });
  try {
    ctx.store.updateSettings({
      asrProvider: "openai_compatible",
      asrBaseUrl: model.url.origin + "/v1",
      asrApiKey: "test",
    });
    const headers = { "X-EchoNote-ASR": mediaConsent(ctx.store.getSettings()) };
    const file = ctx.makeFile("clip.wav", "sine=duration=2");
    expect((await ctx.upload("clip.wav", file, headers)).status).toBe(201);
    const id = ctx.store.listItems()[0]!.id;
    expect(ctx.orchestrator.isRunning(id)).toBeTrue();
    expect((await ctx.app.request("/api/items/" + id, { method: "DELETE" })).ok).toBeTrue();
    await waitUntil(() => !ctx.orchestrator.isRunning(id));
    expect(ctx.store.listItems()).toHaveLength(0);
    expect(readdirSync(ctx.store.audioRoot)).toEqual([]);
  } finally {
    model.stop(true);
  }
});
