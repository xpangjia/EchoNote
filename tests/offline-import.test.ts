import { engineStatus, connectionId } from "../shared/engines";
import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server/app";
import { EchoNoteStore } from "../server/db/store";

const srt = "1\r\n00:00:01,200 --> 00:00:01,400\r\n你好\r\n\r\n2\r\n00:00:02,000 --> 00:00:05,000\r\n你好";
const vtt = "\uFEFFWEBVTT\n\nNOTE Test\n\ncue-1\n00:01.000 --> 00:03.500 align:start\nA single line.";

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), "en-subtitles-"));
  const store = new EchoNoteStore(join(dir, "test.db"));
  const { app, orchestrator } = createApp({ store });
  return {
    store,
    app,
    orchestrator,
    attach: (id: string, body = vtt) =>
      app.request("/api/subtitles?name=recording.vtt&itemId=" + encodeURIComponent(id), {
        method: "POST",
        body,
      }),
    upload: (name: string, body: string | Uint8Array) =>
      app.request("/api/subtitles?name=" + encodeURIComponent(name), {
        method: "POST",
        body: typeof body === "string" ? body : new Blob([new Uint8Array(body)]),
      }),
    [Symbol.dispose]() {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const youtube = {
  platform: "youtube",
  externalId: "example1234",
  sourceUrl: "https://www.youtube.com/watch?v=example1234",
} as const;

function failImport(store: EchoNoteStore, id: string, code = "YOUTUBE_RATE_LIMITED") {
  store.transitionStage(id, "resolving", 5, "");
  store.transitionStage(id, "failed", 0, "请求受限", { code, message: "请求受限", step: "获取字幕" });
}

test("限流失败后列表和详情显示视频标识，本地补字幕复用原笔记且不再触发在线重试", async () => {
  using ctx = sandbox();
  const { id } = ctx.store.createItem({
    ...youtube,
    importOptions: { summaryPreset: "deep-notes", autoSummarize: true, autoTranslate: true },
  });
  failImport(ctx.store, id);
  const original = ctx.store.getItemDetail(id)!;
  expect(original.title).toBe("YouTube · example1234");
  expect(ctx.store.listItems()[0]?.title).toBe(original.title);
  expect((await ctx.attach(id, "invalid")).status).toBe(400);
  expect(ctx.store.getItemDetail(id)).toEqual(original);

  const start = spyOn(ctx.orchestrator, "startPipeline").mockImplementation(() => {});
  const res = await ctx.attach(id);
  expect(res.status).toBe(200);
  const { item } = await res.json();
  expect(item).toMatchObject({
    ...youtube,
    id,
    title: "recording",
    stage: "ready",
    progressPercent: 100,
    errorCode: null,
    errorMessage: null,
    importFailures: original.importFailures,
    transcriptSource: "subtitle",
    resolverStrategy: "local_subtitle",
    transcriptRevision: 1,
    sourceLanguage: "en",
    durationSec: 4,
    hasAudio: false,
    segmentCount: 1,
    summaries: [],
    translations: [],
  });
  expect(item.segments[0].text).toBe("A single line.");
  expect(ctx.store.listItems()).toHaveLength(1);
  expect((await ctx.attach(id, srt)).status).toBe(409);
  expect((await ctx.app.request("/api/items/" + id + "/retry", { method: "POST" })).status).toBe(409);
  expect(start).not.toHaveBeenCalled();
  expect(ctx.store.getItemDetail(id)).toEqual(item);
});

test("限流后补字幕保留原始标题、作者和时长，并发上传仅接收一次", async () => {
  using ctx = sandbox();
  const { id } = ctx.store.createItem(youtube);
  const metadata = { title: "山谷回声", author: "EchoNote", durationSec: 78 };
  ctx.store.updateMetadata(id, metadata);
  failImport(ctx.store, id);
  const uploads = await Promise.all([ctx.attach(id), ctx.attach(id, srt)]);
  expect(uploads.map((res) => res.status).sort()).toEqual([200, 409]);
  expect(ctx.store.getItemDetail(id)).toMatchObject({ ...metadata, transcriptRevision: 1 });
  expect(ctx.store.listItems()).toHaveLength(1);
});

test("在途的在线重试不能覆盖刚补好的字幕", async () => {
  using ctx = sandbox();
  const { id } = ctx.store.createItem(youtube);
  failImport(ctx.store, id);
  const start = spyOn(ctx.orchestrator, "startPipeline").mockImplementation(() => {});
  const stream = new TransformStream<Uint8Array>();
  const writer = stream.writable.getWriter();
  const retry = ctx.app.request("/api/items/" + id + "/retry", {
    method: "POST",
    headers: { "content-length": "2" },
    body: stream.readable,
  });
  await writer.write(new TextEncoder().encode("{"));
  const upload = await ctx.attach(id);
  await writer.write(new TextEncoder().encode("}"));
  await writer.close();
  expect((await retry).status).toBe(409);
  expect(start).not.toHaveBeenCalled();
  expect(upload.status).toBe(200);
  expect(ctx.store.getItemDetail(id)?.segments[0]?.text).toBe("A single line.");
});

test("只允许补充没有音轨和文稿的 YouTube 限流或验证受阻记录", async () => {
  using ctx = sandbox();
  const { store } = ctx;
  expect((await ctx.attach("missing")).status).toBe(404);
  expect((await ctx.attach("")).status).toBe(404);
  const busy = store.createItem(youtube);
  const withAudio = store.createItem(youtube);
  const withTranscript = store.createItem(youtube);
  const otherPlatform = store.createItem({ ...youtube, platform: "bilibili" });
  const otherError = store.createItem(youtube);
  store.updateMetadata(withAudio.id, { audioUrl: "https://example.invalid/media" });
  store.replaceSegments(withTranscript.id, [{ seq: 1, startMs: 0, endMs: 1000, text: "保留" }]);
  for (const item of [withAudio, withTranscript, otherPlatform]) failImport(store, item.id);
  failImport(store, otherError.id, "YOUTUBE_RESOLVE_FAILED");
  const before = store.listItems();
  for (const { id } of before) expect((await ctx.attach(id)).status).toBe(409);
  expect(store.listItems()).toEqual(before);
  expect(store.getItemDetail(withTranscript.id)?.segments[0]?.text).toBe("保留");
  expect(store.getItemDetail(busy.id)?.stage).toBe("queued");
});

test("本地字幕保留短句和重复句，只生成文稿，允许导出，禁止按链接重跑", async () => {
  using ctx = sandbox();
  const res = await ctx.upload("片段.SRT", srt);
  expect(res.status).toBe(201);
  const [item] = ctx.store.listItems();
  expect(item).toMatchObject({
    title: "片段",
    sourceLanguage: "zh",
    hasAudio: false,
    stage: "ready",
    platform: "local",
    segmentCount: 2,
    summaryCount: 0,
  });
  expect(ctx.store.getItemDetail(item!.id)?.segments.map((s) => [s.startMs, s.endMs, s.text])).toEqual([
    [1200, 1400, "你好"],
    [2000, 5000, "你好"],
  ]);
  const md = await (await ctx.app.request("/api/items/" + item!.id + "/export?type=transcript")).text();
  expect(md).toContain("你好");
  expect(md).not.toContain("原链接");
  expect((await ctx.app.request("/api/items/" + item!.id + "/retry", { method: "POST" })).status).toBe(409);
  expect((await ctx.upload("a.vtt", vtt)).status).toBe(201);
  expect(ctx.store.listItems().find((it) => it.title === "a")?.segmentCount).toBe(1);
});

test("错误扩展名、坏时间、过大、内容不全和非法编码不留下空笔记", async () => {
  using ctx = sandbox();
  for (const body of [
    "",
    "hello",
    srt.replace("01,400", "00,000"),
    srt.replace("02,000", "80,000"),
    srt + "\n\n3\nwrong",
    new Uint8Array([0xff, 0xff]),
  ]) {
    expect((await ctx.upload("bad.srt", body)).status).toBe(400);
  }
  expect((await ctx.upload("file.txt", vtt)).status).toBe(400);
  expect((await ctx.upload("bad.vtt", "a".repeat(2097153))).status).toBe(413);
  expect(ctx.store.listItems()).toHaveLength(0);
});

test("设置和测试共用密钥规则，切换服务不沿用另一家的密钥", async () => {
  using ctx = sandbox();
  const { store } = ctx;
  store.updateSettings({
    llmProvider: "openai_compatible",
    llmBaseUrl: "https://a.example/v1",
    llmApiKey: "test-a",
    asrProvider: "openai_compatible",
    asrApiKey: "test-b",
  });
  store.updateSettings({ llmModel: "other" });
  expect(store.getSettings().llmApiKey).toBe("test-a");
  const next = store.updateSettings({ llmBaseUrl: "https://b.example/v1", asrProvider: "local_whisper" });
  expect(next.hasLlmApiKey).toBe(false);
  expect(next.hasAsrApiKey).toBe(false);
  expect(store.updateSettings({ llmBaseUrl: "https://c.example", llmApiKey: "new-key" }).hasLlmApiKey).toBe(
    true
  );
  const res = await ctx.app.request("/api/settings/test", {
    method: "POST",
    body: JSON.stringify({ llmProvider: "unknown" }),
  });
  expect(res.status).toBe(400);
});

test("重新导入成功仍能查看失败阶段，历史不保存链接与错误原文", () => {
  using ctx = sandbox();
  const { store } = ctx;
  const { id } = store.createItem({
    platform: "youtube",
    sourceUrl: "https://example.org/?secret=hidden",
    externalId: null,
  });
  store.transitionStage(id, "resolving", 5, "");
  store.transitionStage(id, "failed", 0, "hidden", {
    code: "YOUTUBE_VERIFICATION_REQUIRED",
    message: "hidden",
    step: "获取字幕",
  });
  store.transitionStage(id, "resolving", 5, "");
  store.transitionStage(id, "ready", 100, "");
  const detail = store.getItemDetail(id)!;
  expect(detail.errorCode).toBeNull();
  expect(detail.importFailures[0]).toMatchObject({
    code: "YOUTUBE_VERIFICATION_REQUIRED",
    step: "获取字幕",
    runtime: Bun.version,
  });
  expect(JSON.stringify(detail.importFailures)).not.toContain("hidden");
});

test("字幕只去掉格式，不删除比较表达式", async () => {
  using ctx = sandbox();
  const res = await ctx.upload("课堂.vtt", vtt.replace("A single line.", "<i>2 < 3 且 5 > 4</i>"));
  expect((await res.json()).item.segments[0].text).toBe("2 < 3 且 5 > 4");
});

test("本机 Ollama 云模型提示外发，自定义模型的成功测试绑定服务和型号", () => {
  using ctx = sandbox();
  const config = ctx.store.updateSettings({ llmModel: "demo:cloud" });
  const caps = {
    ollamaAvailable: true,
    ollamaModels: ["demo:cloud"],
    whisperModels: [],
    ffmpegAvailable: false,
    whisperCliAvailable: false,
    ytDlpAvailable: false,
    douyinOpenCliAvailable: false,
  };
  const remote = engineStatus("llm", config, caps);
  expect(remote.remote).toBe(true);
  expect(remote.hint).toContain("云");
  const alias = { ...config, llmModel: "my-alias" };
  const verified = connectionId(alias);
  expect(engineStatus("llm", alias, caps, verified).state).toBe("detected");
  expect(engineStatus("llm", { ...alias, llmBaseUrl: "http://localhost:1234" }, caps, verified).state).toBe(
    "missing"
  );
  expect(engineStatus("llm", { ...alias, llmModel: "new-alias" }, caps, verified).state).toBe("missing");
});

test("对另一服务测试模型时不发送上一服务的密钥", async () => {
  using ctx = sandbox();
  let requests = 0;
  const fake = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      requests++;
      return Response.json({});
    },
  });
  try {
    ctx.store.updateSettings({
      llmProvider: "openai_compatible",
      llmBaseUrl: "https://a.example/",
      llmApiKey: "fake-only",
    });
    const result = await ctx.app.request("/api/settings/test", {
      method: "POST",
      body: JSON.stringify({ llmBaseUrl: fake.url.href }),
    });
    expect((await result.json()).ok).toBe(false);
    expect(requests).toBe(0);
    expect(ctx.store.getSettings().llmBaseUrl).toBe("https://a.example/");
  } finally {
    fake.stop(true);
  }
});
