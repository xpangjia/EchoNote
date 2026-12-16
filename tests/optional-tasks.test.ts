import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server/app";
import { EchoNoteStore } from "../server/db/store";
import type { MediaItemDetail } from "../shared/domain";

const captions = `WEBVTT

00:00:00.000 --> 00:00:06.000
First line.

00:00:30.000 --> 00:00:35.000
Second line.

00:01:00.000 --> 00:01:05.000
Last line.
`;
const input = "https://www.youtube.com/watch?v=example1234";
const processes: { spawn(cmd: string[], opts: { stdout: "pipe"; stderr: "pipe" }): unknown } = Bun;
let temp: string;
let store: EchoNoteStore;
let service: ReturnType<typeof createApp>;
let restore: () => void;
let hasCaptions: boolean;
let calls: string[];
let simulateAudio: boolean;
let stopSecond = false;
let sparseRepeat = false;
let metadataRequests = 0;
let reject: Set<string>;
let onSummary: (prompt: string) => Promise<void>;

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "echonote-tasks-"));
  store = new EchoNoteStore(join(temp, "test.db"));
  hasCaptions = true;
  calls = [];
  simulateAudio = false;
  stopSecond = false;
  sparseRepeat = false;
  metadataRequests = 0;
  reject = new Set();
  onSummary = async () => {};
  const model = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as { messages: { content: string }[] };
      const task = body.messages[0]?.content.includes("译审") ? "translation" : "summary";
      calls.push(task);
      if (task === "summary") await onSummary(body.messages.at(-1)!.content);
      if (reject.has(task)) return new Response("synthetic credential", { status: 401 });
      const content =
        task === "summary"
          ? "示例总结。"
          : JSON.stringify([1, 2, 3].map((seq) => ({ seq, text: "示例译文。" })));
      return Response.json({ choices: [{ message: { content } }] });
    },
  });
  const spawn = spyOn(processes, "spawn");
  const which = spyOn(Bun, "which").mockReturnValue("/mock/bin/tool");
  restore = () => {
    which.mockRestore();
    spawn.mockRestore();
    model.stop(true);
  };
  spawn.mockImplementation((cmd) => {
    if (cmd.includes("--dump-single-json")) metadataRequests++;
    if (simulateAudio && (cmd[0] !== "yt-dlp" || cmd.includes("-x"))) {
      if (cmd[0] === "yt-dlp") writeFileSync(cmd[cmd.indexOf("-o") + 1]!.replace("%(ext)s", "m4a"), "sample");
      if (stopSecond && cmd[0] === "ffmpeg" && cmd[cmd.indexOf("-ss") + 1] === "300") {
        return {
          stdout: new Response("").body!,
          stderr: new Response("secret diagnostics").body!,
          exited: Promise.resolve(1),
        };
      }
      if (cmd[0] === "whisper-cli") {
        const transcription = sparseRepeat
          ? [0, 30_000, 60_000].map((from) => ({ offsets: { from, to: from + 29_980 }, text: "Start here." }))
          : [{ offsets: { from: 0, to: 2000 }, text: "local transcript" }];
        writeFileSync(cmd[cmd.indexOf("-of") + 1]! + ".json", JSON.stringify({ transcription }));
      }
      return {
        stdout: new Response(cmd[0] === "ffprobe" ? "1890" : "").body!,
        stderr: new Response("").body!,
        exited: Promise.resolve(0),
      };
    }
    if (cmd[0] !== "yt-dlp" || cmd.includes("-x")) {
      calls.push("unexpected media request");
      throw new Error("Unexpected media request");
    }
    if (cmd.includes("--write-subs") && hasCaptions) {
      const path = cmd[cmd.indexOf("-o") + 1]!;
      writeFileSync(path.replace("%(ext)s", "en.vtt"), captions);
    }
    return {
      stdout: Response.json({
        title: "sample",
        duration: 70,
        subtitles: hasCaptions ? { en: [{ url: "https://example.org/track.vtt", ext: "vtt" }] } : {},
      }).body!,
      stderr: new Response("").body!,
      exited: Promise.resolve(0),
    };
  });
  store.updateSettings({
    whisperModelPath: join(temp, "missing.bin"),
    llmProvider: "openai_compatible",
    llmBaseUrl: "http://127.0.0.1:" + model.port,
    llmModel: "fixture",
    llmApiKey: "test-only",
  });
  service = createApp({ store });
});

afterEach(() => {
  restore();
  store.close();
  rmSync(temp, { recursive: true, force: true });
});

async function post(path: string, data?: unknown) {
  return service.app.request("/api/items" + path, { method: "POST", body: JSON.stringify(data) });
}

async function create(options: object) {
  const res = await post("", { input, ...options });
  expect(res.status).toBe(201);
  return ((await res.json()) as { item: { id: string } }).item.id;
}

async function result(id: string) {
  const timeout = AbortSignal.timeout(3000);
  while (service.orchestrator.isRunning(id)) {
    timeout.throwIfAborted();
    await Bun.sleep(5);
  }
  const res = await service.app.request("/api/items/" + id);
  return ((await res.json()) as { item: MediaItemDetail }).item;
}

async function assertReadable(id: string) {
  const res = await service.app.request("/api/items/" + id + "/export?type=transcript");
  expect(res.status).toBe(200);
  expect(await res.text()).toContain("Last line.");
}

for (const autoSummarize of [false, true]) {
  for (const autoTranslate of [false, true]) {
    test(`有字幕时独立选择总结 ${autoSummarize} 和翻译 ${autoTranslate}`, async () => {
      const id = await create({ autoSummarize, autoTranslate, targetLang: "zh" });
      const item = await result(id);
      expect(item.stage).toBe("ready");
      expect(item.segments).toHaveLength(3);
      expect(item.summaries).toHaveLength(autoSummarize ? 1 : 0);
      expect(item.translations[0]?.entries.length ?? 0).toBe(autoTranslate ? 3 : 0);
      expect(calls).toEqual([
        ...(autoSummarize ? ["summary"] : []),
        ...(autoTranslate ? ["translation"] : []),
      ]);
      await assertReadable(id);
    });
  }
}

test("旧接口省略选项仍生成总结，不默认翻译", async () => {
  const item = await result(await create({}));
  expect(item.stage).toBe("ready");
  expect(item.summaries[0]?.content).toBe("示例总结。");
  expect(calls).toEqual(["summary"]);
});

test("总结请求标明音频总秒数，保留可回听的段落时间戳", async () => {
  const note = store.importSubtitles("短片", [{ seq: 1, startMs: 1000, endMs: 5000, text: "开馆。" }], "zh");
  let prompt = "";
  onSummary = async (text) => {
    prompt = text;
  };
  const response = await post("/" + note.id + "/summaries", { preset: "quick-brief" });
  expect(response.status).toBe(201);
  expect(prompt).toContain("总时长：5 秒");
  expect(prompt).toContain("[00:01] 开馆。");
});

test("总结鉴权失败后照常翻译，手动总结只读主稿", async () => {
  reject.add("summary");
  const id = await create({ autoSummarize: true, autoTranslate: true, targetLang: "zh" });
  const item = await result(id);
  expect(item.stage).toBe("ready");
  expect(item.errorCode).toBeNull();
  expect(item.progressMessage).toMatch(/总结.*密钥/);
  expect(item.progressMessage).not.toContain("synthetic credential");
  expect(item.translations[0]?.status).toBe("ready");
  await assertReadable(id);
  expect((await post("/" + id + "/summaries", { preset: "deep-notes" })).status).toBe(500);
  expect((await result(id)).stage).toBe("ready");
  reject.clear();
  expect((await post("/" + id + "/summaries", { preset: "deep-notes" })).status).toBe(201);
  const retry = await result(id);
  expect(retry.summaries[0]?.content).toBe("示例总结。");
  expect(retry.progressMessage).not.toContain("总结失败");
  await assertReadable(id);
});

test("翻译故障保留总结和主稿，手动翻译仍可重试", async () => {
  reject.add("translation");
  const id = await create({ autoTranslate: true, targetLang: "zh" });
  const item = await result(id);
  expect(item.stage).toBe("ready");
  expect(item.progressMessage).toMatch(/翻译.*密钥/);
  expect(item.summaries[0]?.content).toBe("示例总结。");
  expect(item.translations[0]?.status).toBe("failed");
  expect((await post("/" + id + "/translations", { targetLang: "zh" })).status).toBe(500);
  expect((await result(id)).stage).toBe("ready");
  await assertReadable(id);
  reject.clear();
  expect((await post("/" + id + "/translations", { targetLang: "zh" })).status).toBe(201);
  const retry = await result(id);
  expect(retry.translations[0]?.status).toBe("ready");
  expect(retry.progressMessage).not.toContain("翻译失败");
});

test("无可用字幕时先检测语音设置，重启后重试沿用原选项", async () => {
  hasCaptions = false;
  const id = await create({
    autoSummarize: false,
    autoTranslate: true,
    targetLang: "zh",
    maxMinutes: 10,
  });
  const first = await result(id);
  expect(first.errorCode).toBe("ASR_SETUP_REQUIRED");
  expect(first.errorMessage).toContain("Whisper");
  expect(calls).toEqual([]);
  store.close();
  store = new EchoNoteStore(join(temp, "test.db"));
  service = createApp({ store });
  store.updateSettings({ asrProvider: "openai_compatible", asrApiKey: "" });
  expect((await post("/" + id + "/retry", {})).status).toBe(200);
  const second = await result(id);
  expect(second.errorCode).toBe("ASR_SETUP_REQUIRED");
  expect(second.errorMessage).toContain("密钥");
  expect(calls).toEqual([]);
  hasCaptions = true;
  expect(store.getPublicSettings().hasLlmApiKey).toBe(false);
  store.updateSettings({ llmApiKey: "test-only" });
  expect((await post("/" + id + "/retry")).status).toBe(200);
  const item = await result(id);
  expect(item.stage).toBe("ready");
  expect(item.translations[0]?.targetLang).toBe("zh");
  expect(calls).toEqual(["translation"]);
});

test("取消正在进行的总结后不继续翻译，主稿仍在", async () => {
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  onSummary = async () => {
    started.resolve();
    await finish.promise;
  };
  const id = await create({ autoTranslate: true });
  try {
    await started.promise;
    const response = await post("/" + id + "/cancel");
    expect(await response.json()).toMatchObject({ cancelled: true });
  } finally {
    finish.resolve();
  }
  expect((await result(id)).stage).toBe("cancelled");
  expect(calls).toEqual(["summary"]);
  await assertReadable(id);
});

test("缺模型后重试只转写最初勾选的十分钟，保留总结模板和指令", async () => {
  hasCaptions = false;
  const id = await create({
    maxMinutes: 10,
    summaryPreset: "quick-brief",
    summaryInstruction: "列出三点",
  });
  expect((await result(id)).errorCode).toBe("ASR_SETUP_REQUIRED");
  expect((await post("/" + id + "/retry", { maxMinutes: -1 })).status).toBe(400);
  writeFileSync(store.getSettings().whisperModelPath, "mock model");
  simulateAudio = true;
  expect((await post("/" + id + "/retry", {})).status).toBe(200);
  const item = await result(id);
  expect(item.stage).toBe("ready");
  expect(item.segments.map((s) => s.startMs)).toEqual([0, 300000]);
  expect(item.summaries[0]?.preset).toBe("quick-brief");
  expect(item.summaries[0]?.instruction).toContain("列出三点");
  expect(calls).toEqual(["summary"]);
});

test("旧库迁移保留设置和已转写文稿，首次总结被重启打断后仍可导出", async () => {
  const id = await create({ autoSummarize: false });
  await result(id);
  store.transitionStage(id, "summarizing", 78, "正在生成总结");
  store.close();
  const path = join(temp, "test.db");
  const old = new Database(path);
  old.exec("ALTER TABLE items DROP COLUMN import_options");
  old.close();
  store = new EchoNoteStore(path);
  service = createApp({ store });
  expect(store.getSettings().llmModel).toBe("fixture");
  expect(store.getPublicSettings().hasLlmApiKey).toBe(false);
  store.updateSettings({ llmApiKey: "test-only" });
  const item = await result(id);
  expect(item.stage).toBe("ready");
  expect(item.progressMessage).toContain("重启");
  await assertReadable(id);
  expect((await post("/" + id + "/retry", {})).status).toBe(200);
  expect((await result(id)).summaries[0]?.content).toBe("示例总结。");
});

test("网络音轨重试保住已转写的片段，按原上限完成后再执行文字任务", async () => {
  hasCaptions = false;
  simulateAudio = true;
  stopSecond = true;
  writeFileSync(store.getSettings().whisperModelPath, "mock model");
  const id = await create({ maxMinutes: 10, autoSummarize: true });
  const failed = await result(id);
  expect(failed.stage).toBe("failed");
  expect(failed.segments.map((x) => x.startMs)).toEqual([0]);
  expect(failed.errorMessage).not.toContain("secret");
  expect(failed.transcribedSec).toBe(300);
  expect((await post("/" + id + "/retry", {})).status).toBe(200);
  expect((await result(id)).segments).toEqual(failed.segments);
  stopSecond = false;
  expect((await post("/" + id + "/retry", {})).status).toBe(200);
  const item = await result(id);
  expect(item.stage).toBe("ready");
  expect(item.segments.map((x) => x.startMs)).toEqual([0, 300000]);
  expect(item.transcribedSec).toBe(600);
  expect(calls).toEqual(["summary"]);
});

test("首片疑似配乐时停在本机，重试复用音轨，识别正常后才允许总结", async () => {
  hasCaptions = false;
  simulateAudio = true;
  sparseRepeat = true;
  writeFileSync(store.getSettings().whisperModelPath, "mock model");
  const id = await create({ maxMinutes: 3, autoSummarize: true });
  const failed = await result(id);
  expect(failed.errorCode).toBe("ASR_REPETITIVE_TRANSCRIPT");
  expect(failed.segments).toEqual([]);
  expect(failed.hasAudio).toBe(true);
  expect(calls).toEqual([]);
  expect(metadataRequests).toBe(1);
  sparseRepeat = false;
  expect((await post("/" + id + "/retry", {})).status).toBe(200);
  const saved = await result(id);
  expect(saved.stage).toBe("ready");
  expect(saved.transcribedSec).toBe(180);
  expect(saved.segments.map((s) => s.text)).toEqual(["local transcript"]);
  expect(calls).toEqual(["summary"]);
  expect(metadataRequests).toBe(1);
});
