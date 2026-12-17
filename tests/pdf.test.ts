import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server/app";
import { EchoNoteStore } from "../server/db/store";
import { pdfHtml } from "../server/services/pdf-template";
import { pdfOptions } from "../shared/pdf";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "echonote-pdf-"));
  const store = new EchoNoteStore(join(dir, "library.db"));
  const segments = [
    { seq: 1, startMs: 0, endMs: 2000, text: "Morning fog." },
    { seq: 2, startMs: 2000, endMs: 4000, text: "An empty bridge." },
  ];
  const { id } = store.importSubtitles("沿河漫步", segments, "en");
  store.updateMetadata(id, { shownotesHtml: '<p>河畔散步指南</p><img src="https://example.org/cover.jpg">' });
  const addSummary = (content: string) =>
    store.createSummaryVersion({
      itemId: id,
      model: "demo",
      title: "纪要",
      instruction: "内部提示",
      content,
      preset: "deep-notes",
    });
  const first = addSummary("最初的记录");
  const latest = addSummary("**天气变化**\n\n![插图](https://example.org/picture.jpg)");
  function translate(targetLang: "zh" | "ja", lines: string[]) {
    const job = store.upsertTranslationStart({ itemId: id, model: "demo", targetLang, totalBatches: 1 });
    store.saveTranslationBatch(
      job,
      segments.map(({ text, ...row }, i) => ({
        ...row,
        sourceText: text,
        translatedText: lines[i]!,
      })),
      1
    );
    store.finishTranslation(job, "ready");
  }
  translate("zh", ["晨雾。", "空荡荡的桥。"]);
  return {
    store,
    id,
    first,
    latest,
    translate,
    read: () => store.getItemDetail(id)!,
    [Symbol.dispose]() {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("PDF 默认包含简介、最新总结和译文，排除提示词、外部图片和未选版本", () => {
  using ctx = fixture();
  const item = ctx.read();
  const { initial } = pdfOptions(item);
  expect(initial).toEqual({
    revision: item.transcriptRevision,
    intro: true,
    summaryId: ctx.latest.id,
    transcript: { mode: "translated", lang: "zh" },
  });
  const html = pdfHtml(item, initial);
  for (const word of ["沿河漫步", "河畔散步指南", "天气变化", "晨雾。", "空荡荡的桥。"])
    expect(html).toContain(word);
  for (const word of ["最初的记录", "内部提示", "Morning fog.", "example.org", "**天气变化**"])
    expect(html).not.toContain(word);
});

test("PDF 可单独导出指定总结，也可只导出指定语言的双语文稿", () => {
  using ctx = fixture();
  ctx.translate("ja", ["朝霧。", "誰もいない橋。"]);
  const item = ctx.read();
  const { initial } = pdfOptions(item, { mode: "bilingual", lang: "ja", summaryId: ctx.first.id });
  const summary = pdfHtml(item, { ...initial, intro: false, transcript: null });
  expect(summary).toContain("最初的记录");
  expect(summary).not.toMatch(/天气变化|河畔散步指南|朝霧|Morning fog/);
  const rows = pdfHtml(item, { ...initial, intro: false, summaryId: null });
  expect(rows).toContain("Morning fog.");
  expect(rows).toContain("朝霧。");
  expect(rows).not.toMatch(/最初的记录|河畔散步指南|晨雾/);
});

test("只有节目简介也可导出，保留可读文字并排除脚本、图片和内部地址", () => {
  using ctx = fixture();
  const item = ctx.store.createItem({
    platform: "wechat",
    title: "视频号预览",
    externalId: "Example123",
    sourceUrl: "https://weixin.qq.com/sph/Example123",
  });
  item.shownotesHtml =
    '<p>山间 A &amp; B</p><script>不要显示</script><img src="https://example.org/cover.jpg">';
  item.audioUrl = "https://example.org/temporary-audio";
  item.localAudioPath = "/temporary/hidden-audio.m4a";
  const { initial } = pdfOptions(item);
  expect(initial).toMatchObject({ intro: true, summaryId: null, transcript: null });
  const html = pdfHtml(item, initial);
  expect(html).toContain("山间 A &amp; B");
  expect(html).not.toMatch(/不要显示|<img\b|<script\b|example\.org|hidden-audio/i);
});

test("PDF 只保留对齐的译文，修订过的段落保留原文并标记待翻译", () => {
  using ctx = fixture();
  const [first, second] = ctx.read().segments;
  ctx.store.replaceSegments(ctx.id, [first!, { ...second!, text: "Boats arrive." }]);
  const item = ctx.read();
  const { initial, languages } = pdfOptions(item);
  expect(languages).toEqual([{ lang: "zh", count: 1 }]);
  const html = pdfHtml(item, initial);
  for (const word of ["晨雾。", "待翻译", "Boats arrive.", "早期文稿"]) expect(html).toContain(word);
  expect(html).not.toMatch(/空荡荡的桥|An empty bridge/);
});

test("无翻译或总结时可导出完整长文，忽略空简介且不会执行正文标签", () => {
  using ctx = fixture();
  const item = ctx.store.importSubtitles(
    "长稿",
    Array.from({ length: 321 }, (_, i) => ({
      seq: i + 1,
      startMs: i * 3000,
      endMs: i * 3000 + 3000,
      text: "站点 " + (i + 1) + " <script>测试</script>",
    })),
    "zh"
  );
  item.shownotesHtml = "<p>&nbsp;</p><script>注入内容</script>";
  const { initial } = pdfOptions(item);
  expect(initial).toMatchObject({ intro: false, summaryId: null, transcript: { mode: "source" } });
  const html = pdfHtml(item, initial);
  expect(html.match(/站点 \d+/g)).toHaveLength(321);
  expect(html).toContain("站点 321");
  expect(html).not.toMatch(/<script\b|注入内容/i);
});

test("PDF 导出拒绝空选择、错误参数、跨笔记版本及过期请求", async () => {
  using ctx = fixture();
  const { app } = createApp({ store: ctx.store, autoStartPipeline: false });
  const { initial } = pdfOptions(ctx.read());
  const post = async (value: unknown, id = ctx.id) =>
    (
      await app.request("/api/items/" + id + "/export/pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(value),
      })
    ).status;
  expect(await post(initial, "missing")).toBe(404);
  expect(await post({ ...initial, intro: false, transcript: null, summaryId: null })).toBe(400);
  expect(await post({ ...initial, transcript: { mode: "translated" } })).toBe(400);
  expect(await post({ ...initial, html: "不可提交自定义 HTML" })).toBe(400);
  expect(await post({ ...initial, transcript: { mode: "bilingual", lang: "ja" } })).toBe(409);
  const other = ctx.store.importSubtitles("另一条笔记", ctx.read().segments, "en");
  expect(
    await post({ ...initial, revision: other.transcriptRevision, intro: false, transcript: null }, other.id)
  ).toBe(409);
  ctx.store.updateMetadata(ctx.id, { shownotesHtml: null });
  expect(await post(initial)).toBe(409);
  ctx.store.appendSegments(ctx.id, [{ startMs: 4000, endMs: 5000, text: "Sunset." }]);
  expect(await post({ ...initial, intro: false })).toBe(409);
});
