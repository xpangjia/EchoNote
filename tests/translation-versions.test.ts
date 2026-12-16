import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server/app";
import { EchoNoteStore } from "../server/db/store";
import { alignPresetTranslationSegments } from "../server/adapters/platforms/resolver";
import type { TranslationEntry } from "../shared/domain";

const primary = [
  { seq: 1, startMs: 0, endMs: 3000, text: "First line." },
  { seq: 2, startMs: 4000, endMs: 6000, text: "Second line." },
];
const entries: TranslationEntry[] = primary.map(({ text, ...segment }) => ({
  ...segment,
  sourceText: text,
  translatedText: `旧译文第${segment.seq}句。`,
}));
const appended = { startMs: 7000, endMs: 9000, text: "New line." };
let dir: string;
let path: string;
let store: EchoNoteStore;
let id: string;
let service: ReturnType<typeof createApp>;
let requests: number[][];
let summaryInputs: string[];
let summaryText: string;
let translatedText: (seq: number) => string;
let model: ReturnType<typeof Bun.serve>;
let hold: () => Promise<void>;
let omit: number[];
const detail = () => store.getItemDetail(id)!;
const current = () => detail().translations.find((t) => t.targetLang === "zh")!;
const start = (model = "fixture") =>
  store.upsertTranslationStart({ itemId: id, targetLang: "zh", model, totalBatches: 1 });

function publish() {
  const job = start();
  store.saveTranslationBatch(job, entries, 1);
  expect(store.finishTranslation(job, "ready")).toBe(true);
  return job;
}

function post(path: string, data = {}) {
  return service.app.request("/api/items/" + id + path, {
    method: "POST",
    body: JSON.stringify(data),
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "echonote-versions-"));
  path = join(dir, "live", "echo.db");
  store = new EchoNoteStore(path);
  id = store.importSubtitles("Fixture", primary, "en").id;
  service = createApp({ store, autoStartPipeline: false });
  requests = [];
  summaryInputs = [];
  summaryText = "测试总结。";
  translatedText = (seq) => `新译文第${seq}句。`;
  omit = [];
  hold = async () => {};
  model = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const { messages } = (await req.json()) as { messages: { content: string }[] };
      const line = messages.at(-1)!.content;
      const translate = messages[0]!.content.includes("译审");
      const seqs = translate
        ? (JSON.parse(line.slice(line.indexOf("["))) as { seq: number }[]).map((s) => s.seq)
        : [];
      if (translate) requests.push(seqs);
      else summaryInputs.push(messages.map((m) => m.content).join("\n"));
      await hold();
      const content = !translate
        ? summaryText
        : JSON.stringify(
            seqs.filter((seq) => !omit.includes(seq)).map((seq) => ({ seq, text: translatedText(seq) }))
          );
      return Response.json({ choices: [{ message: { content } }] });
    },
  });
  store.updateSettings({
    llmProvider: "openai_compatible",
    llmBaseUrl: "http://127.0.0.1:" + model.port,
    llmModel: "fixture",
    llmApiKey: "local-demo",
  });
});

afterEach(() => {
  model.stop(true);
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

test("平台字幕不补原文，手动翻译只请求缺段，续转和同序号文字、时间变化只请求改动段", async () => {
  const aligned = alignPresetTranslationSegments(primary, [
    { ...primary[0]!, text: "平台原译。" },
    { ...primary[1]!, text: primary[1]!.text },
    { seq: 3, startMs: 6100, endMs: 7000, text: "无时间重叠。" },
  ]);
  expect(aligned.map((e) => e.seq)).toEqual([1]);
  const job = start("官方自带字幕");
  store.saveTranslationBatch(job, aligned, 1);
  expect(store.finishTranslation(job, "ready")).toBe(false);
  expect(current().stale).toBe(true);
  expect(current().publishedVersionId).toBeNull();
  expect(detail().translationLangs).toEqual([]);
  const generate = () => post("/translations", { targetLang: "zh" });
  expect((await generate()).status).toBe(201);
  expect(current().entries.map((entry) => entry.model)).toEqual(["官方自带字幕", "fixture"]);
  const first = current().publishedVersionId;
  store.replaceSegments(id, primary);
  expect(detail().transcriptRevision).toBe(1);
  expect(current().stale).toBe(false);
  store.appendSegments(id, [appended]);
  expect(current().stale).toBe(true);
  expect(detail().translationLangs).toEqual([]);
  expect((await generate()).status).toBe(201);
  expect(current().stale).toBe(false);
  const changed = detail().segments;
  changed[0]!.text = "Edited line.";
  changed[1]!.endMs++;
  store.replaceSegments(id, changed);
  expect(current().entries.map((e) => e.seq)).toEqual([3]);
  expect((await generate()).status).toBe(201);
  expect(requests).toEqual([[2], [3], [1, 2]]);
  expect(detail().translationLangs).toEqual(["zh"]);
  const base = "/api/items/" + id + "/translations/zh/versions/" + first;
  const old = await service.app.request(base);
  expect(old.status).toBe(200);
  const { version } = (await old.json()) as { version: { entries: TranslationEntry[] } };
  expect(version.entries[0]?.sourceText).toBe(primary[0]!.text);
  expect(version.entries[0]?.translatedText).toBe("平台原译。");
  expect((await service.app.request(base.replace("zh", "en"))).status).toBe(404);
  expect((await service.app.request(base.replace(id, "other"))).status).toBe(404);
  expect((await post("/translations", { targetLang: "zh", regenerate: true })).status).toBe(201);
  expect(requests.at(-1)).toEqual([1, 2, 3]);
  expect(current().history.map((v) => v.sourceRevision)).toEqual([3, 3, 2, 1]);
  store.deleteItem(id);
  expect((await service.app.request(base)).status).toBe(404);
});

test("失败重译仍能读上版，重启后只重试未通过的行，显式重译可跳过复用", async () => {
  const prior = publish();
  omit = [2];
  expect((await post("/translations", { targetLang: "zh" })).status).toBe(500);
  expect(current().status).toBe("failed");
  expect(current().publishedVersionId).toBe(prior);
  expect(current().entries[0]?.translatedText).toBe(entries[0]!.translatedText);
  expect(current().history).toHaveLength(1);
  expect(requests).toEqual([[1, 2], [2], [2]]);
  store.close();
  store = new EchoNoteStore(path);
  service = createApp({ store, autoStartPipeline: false });
  expect(store.getPublicSettings().hasLlmApiKey).toBe(false);
  store.updateSettings({ llmApiKey: "local-demo" });
  omit = [];
  expect((await post("/translations", { targetLang: "zh" })).status).toBe(201);
  expect(requests.at(-1)).toEqual([2]);
  expect(current().entries[0]?.translatedText).toBe("新译文第1句。");
  expect(current().history).toHaveLength(2);
  store.appendSegments(id, [appended]);
  expect((await post("/translations", { targetLang: "zh", regenerate: true })).status).toBe(201);
  expect(requests.at(-1)).toEqual([1, 2, 3]);
});

test("总结只向模型提供文稿内的署名信息，短稿和长稿均不混入标题与发布者", async () => {
  const title = "【程雨】春日见闻朗读";
  const author = "城市夜读频道";
  const credit = "这篇文章由唐杉撰写，林文朗读。";
  store.updateMetadata(id, { title, author });
  for (const repeats of [1, 2000]) {
    summaryInputs = [];
    store.replaceSegments(
      id,
      primary.map((row) => ({ ...row, text: credit + row.text.repeat(repeats) }))
    );
    expect((await post("/summaries", { preset: "quick-brief" })).status).toBe(201);
    expect(summaryInputs.length).toBeGreaterThan(repeats === 1 ? 0 : 1);
    expect(summaryInputs[0]).toContain(credit);
    for (const prompt of summaryInputs) {
      expect(prompt.includes(title) || prompt.includes(author)).toBe(false);
    }
  }
  expect(detail()).toMatchObject({ title, author });
});

test("长短总结只保留原文回听标记，不把营业时间当作音轨位置", async () => {
  summaryText = "[00:00] 图书馆 9:00 开门。\n[00:02] 阅读。\n- 时间戳：[00:06]\n[00:04] 海洋。\n[1:00:00] 结束。";
  for (const repeats of [1, 2000]) {
    store.replaceSegments(id, primary.map((row) => ({ ...row, text: row.text.repeat(repeats) })));
    expect((await post("/summaries", { preset: "quick-brief" })).status).toBe(201);
    expect(detail().summaries[0]!.content).toBe("[00:00] 图书馆 9:00 开门。\n阅读。\n[00:04] 海洋。\n结束。");
  }
  summaryText = "[00:06]";
  expect((await post("/summaries", { preset: "quick-brief" })).status).toBe(500);
  expect(detail().summaries).toHaveLength(2);
});

test("仅重试模型新增的重复句，保留原文确有的重复和所有时间戳", async () => {
  const source = [
    { ...primary[0]!, text: "Remember the river. Remember the river." },
    { ...primary[1]!, text: "We will meet again in the spring." },
  ];
  store.replaceSegments(id, source);
  const repeated = "记得这条河。记得这条河。";
  const once = "明年春天我们会再见面。";
  translatedText = (seq) => (seq === 1 ? repeated : requests.length === 1 ? once + " " + once : once);
  expect((await post("/translations", { targetLang: "zh" })).status).toBe(201);
  expect(requests).toEqual([[1, 2], [2]]);
  expect(detail().segments).toEqual(source);
  expect(current().entries).toMatchObject(
    source.map(({ text, ...seg }) => ({
      ...seg,
      sourceText: text,
      translatedText: seg.seq === 1 ? repeated : once,
    }))
  );
});

test("英语句点后没有空格也检查重复，保留小数", async () => {
  store.replaceSegments(id, [
    { ...primary[0]!, text: "继续。" },
    { ...primary[1]!, text: "读数为 3.5。" },
  ]);
  translatedText = (seq) =>
    seq === 2 ? "It reads 3.5." : requests.length === 1 ? "Continue.Continue." : "Continue.";
  const result = await post("/translations", { targetLang: "en" });
  expect(result.status).toBe(201);
  expect(requests).toEqual([[1, 2], [1]]);
  expect(
    detail()
      .translations.find((t) => t.targetLang === "en")
      ?.entries.map((e) => e.translatedText)
  ).toEqual(["Continue.", "It reads 3.5."]);
});

test("译文仍有额外重复时保留上一版，下一次只补译问题段", async () => {
  const prior = publish();
  translatedText = (seq) => (seq === 1 ? "第一句。" : "第二句现在开始。第二句现在开始！");
  const response = await post("/translations", { targetLang: "zh" });
  expect(response.status).toBe(500);
  expect(await response.json()).toMatchObject({ error: { code: "TRANSLATION_REPETITION" } });
  expect(requests).toEqual([[1, 2], [2], [2]]);
  expect(current().publishedVersionId).toBe(prior);
  expect(current().entries).toMatchObject(entries);
  translatedText = () => "第二句现在开始。";
  expect((await post("/translations", { targetLang: "zh" })).status).toBe(201);
  expect(requests.at(-1)).toEqual([2]);
  expect(current().entries.map((e) => e.translatedText)).toEqual(["第一句。", "第二句现在开始。"]);
});

test("旧任务迟到和主稿变更均不能覆盖成功版，同语种请求切换时不会误报失败", async () => {
  const published = publish();
  const old = start();
  const next = start();
  expect(store.saveTranslationBatch(old, entries, 1)).toBe(false);
  expect(store.finishTranslation(old, "failed")).toBe(false);
  expect(store.finishTranslation(old, "ready")).toBe(false);
  expect(current().status).toBe("running");
  store.saveTranslationBatch(next, entries, 1);
  store.appendSegments(id, [appended]);
  expect(store.finishTranslation(next, "ready")).toBe(false);
  expect(current().errorMessage).toContain("原文已更新");
  expect(current().publishedVersionId).toBe(published);
  const started = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  hold = async () => {
    if (requests.length === 1) started.resolve();
    else second.resolve();
    await release.promise;
  };
  const events: string[] = [];
  service.orchestrator.bus.subscribe(id, (ev) => {
    if (ev.type === "translation_progress") events.push(ev.status);
  });
  const first = service.orchestrator.generateTranslationSync(id, "zh").catch(() => null);
  await started.promise;
  const winning = service.orchestrator.generateTranslationSync(id, "zh");
  await second.promise;
  expect(await first).toBeNull();
  expect(current().status).toBe("running");
  expect(current().publishedVersionId).toBe(published);
  release.resolve();
  await winning;
  expect(events).not.toContain("failed");
  expect(current().history).toHaveLength(2);
  expect(current().entries).toHaveLength(3);
});

test("可以单独取消某语种重译，原稿和旧版保留", async () => {
  const old = publish();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  hold = async () => {
    started.resolve();
    await release.promise;
  };
  const run = service.orchestrator.generateTranslationSync(id, "zh").catch(() => null);
  await started.promise;
  expect(await (await post("/translations/en/cancel")).json()).toEqual({ ok: true, cancelled: false });
  expect(await (await post("/translations/zh/cancel")).json()).toEqual({ ok: true, cancelled: true });
  release.resolve();
  expect(await run).toBeNull();
  expect(current().status).toBe("failed");
  expect(current().errorMessage).toContain("取消");
  expect(current().publishedVersionId).toBe(old);
  expect(detail().segments).toEqual(primary);
});

test("总结在开始时记录覆盖范围，同步与异步可取消，不重复写入", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  hold = async () => {
    started.resolve();
    await release.promise;
  };
  const pending = post("/summaries", { preset: "deep-notes" });
  await started.promise;
  expect((await post("/summaries", { preset: "deep-notes", async: true })).status).toBe(409);
  store.appendSegments(id, [appended]);
  release.resolve();
  expect((await pending).status).toBe(201);
  expect(detail().summaries[0]).toMatchObject({ sourceRevision: 1, sourceSegmentCount: 2, stale: true });
  const cancelled = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  hold = async () => {
    cancelled.resolve();
    await finish.promise;
  };
  const retry = post("/summaries", { preset: "deep-notes" });
  await cancelled.promise;
  expect(await (await post("/cancel")).json()).toEqual({ ok: true, cancelled: true });
  finish.resolve();
  expect((await retry).status).toBe(409);
  expect(detail().stage).toBe("ready");
  expect(detail().summaries).toHaveLength(1);
  expect(detail().progressMessage).toContain("取消");
});

test("旧库和媒体副本预备回退，重复迁移保留成功版并剔除旧平台占位，未记录覆盖的总结保守标记", () => {
  publish();
  store.createSummaryVersion({
    itemId: id,
    preset: "deep-notes",
    title: "示例",
    instruction: "",
    content: "旧总结",
    model: "fixture",
  });
  const platform = store.upsertTranslationStart({
    itemId: id,
    targetLang: "ja",
    model: "官方自带字幕",
    totalBatches: 1,
  });
  store.saveTranslationBatch(
    platform,
    [
      { ...entries[0]!, translatedText: "こんにちは" },
      { ...entries[1]!, translatedText: primary[1]!.text },
    ],
    1
  );
  writeFileSync(join(store.audioRoot, "sample.wav"), "test fixture");
  store.close();
  // Restore the pre-E schema using the same synthetic item, then take a cold copy.
  const old = new Database(path);
  old.exec(`
    UPDATE translations SET status='ready';
    ALTER TABLE items DROP COLUMN transcript_revision;
    ALTER TABLE summary_versions DROP COLUMN source_revision;
    ALTER TABLE summary_versions DROP COLUMN source_segment_count;
    DROP TABLE translation_versions;
    DROP INDEX idx_translation_job;
    ALTER TABLE translations DROP COLUMN published_version_id;
    ALTER TABLE translations DROP COLUMN job_id;
    ALTER TABLE translations DROP COLUMN source_revision;
    ALTER TABLE translation_entries DROP COLUMN model;
  `);
  const oldSchema = old.query("PRAGMA schema_version").get();
  old.close();
  cpSync(join(dir, "live"), join(dir, "backup"), { recursive: true });

  for (let i = 0; i < 2; i++) {
    store = new EchoNoteStore(path);
    expect(detail().segments).toEqual(primary);
    expect(detail().transcriptRevision).toBe(1);
    expect(detail().summaries[0]).toMatchObject({ sourceRevision: null, stale: true, content: "旧总结" });
    expect(current().history).toHaveLength(1);
    expect(current().entries).toHaveLength(2);
    expect(current().stale).toBe(false);
    const partial = detail().translations.find((t) => t.targetLang === "ja")!;
    expect(partial.entries.map((e) => e.seq)).toEqual([1]);
    expect(partial.stale).toBe(true);
    expect(detail().translationLangs).toEqual(["zh"]);
    expect(readFileSync(join(store.audioRoot, "sample.wav"), "utf8")).toBe("test fixture");
    if (i === 0) store.close();
  }

  cpSync(join(dir, "backup"), join(dir, "rollback"), { recursive: true });
  const restored = new Database(join(dir, "rollback", "echo.db"), { readonly: true });
  expect(restored.query("PRAGMA schema_version").get()).toEqual(oldSchema);
  expect(restored.query("SELECT seq FROM transcript_segments ORDER BY seq").all()).toEqual([
    { seq: 1 },
    { seq: 2 },
  ]);
  expect(
    restored
      .query("SELECT translated_text FROM translation_entries WHERE translation_id=? AND seq=2")
      .get(platform)
  ).toEqual({ translated_text: primary[1]!.text });
  expect(readFileSync(join(dir, "rollback", "audio", "sample.wav"), "utf8")).toBe("test fixture");
  restored.close();
});

test("进程强制终止后丢弃运行状态，保留上版及可续译草稿", async () => {
  const prior = publish();
  store.close();
  const child = Bun.spawn(
    [
      process.execPath,
      "-e",
      `
      import { EchoNoteStore } from ${JSON.stringify(join(import.meta.dir, "../server/db/store.ts"))};
      const store = new EchoNoteStore(${JSON.stringify(path)});
      const itemId = ${JSON.stringify(id)};
      const job = store.upsertTranslationStart({ itemId, targetLang: "zh", model: "fixture", totalBatches: 2 });
      store.saveTranslationBatch(job, [${JSON.stringify({ ...entries[0]!, translatedText: "第一个新段落。" })}], 1);
      store.transitionStage(itemId, "summarizing", 45, "总结中");
      process.kill(process.pid, "SIGKILL");
    `,
    ],
    { stdout: "ignore", stderr: "pipe" }
  );
  await child.exited;
  store = new EchoNoteStore(path);
  service = createApp({ store, autoStartPipeline: false });
  expect(store.getPublicSettings().hasLlmApiKey).toBe(false);
  store.updateSettings({ llmApiKey: "local-demo" });
  expect(child.signalCode).toBe("SIGKILL");
  expect(current()).toMatchObject({ status: "failed", completedBatches: 1, publishedVersionId: prior });
  expect(current().errorMessage).toContain("重启");
  expect(current().entries[0]!.translatedText).toBe(entries[0]!.translatedText);
  expect(detail().stage).toBe("ready");
  expect(detail().progressMessage).toContain("重启");
  expect((await post("/translations", { targetLang: "zh" })).status).toBe(201);
  expect(requests).toEqual([[2]]);
  expect(current().entries[0]!.translatedText).toBe("第一个新段落。");
});
