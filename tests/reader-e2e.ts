import { chromium } from "playwright-core";
import { createApp } from "../server/app";
import { EchoNoteStore } from "../server/db/store";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import assert from "node:assert/strict";
const tmp = mkdtempSync(join(tmpdir(), "en-reader-proof-"));
const store = new EchoNoteStore(join(tmp, "bench.db"));
const { id } = store.createItem({
  title: "长稿测试 · 样本",
  platform: "local",
  sourceUrl: "",
  externalId: null,
});
const rows = Array.from({ length: 2400 }, (_, i) => ({
  seq: i + 1,
  startMs: 3000 * i,
  endMs: 3000 * i + 2900,
  text: "Example " + (i + 1) + " · We went to the riverside together.",
}));
store.replaceSegments(id, rows);
store.transitionStage(id, "resolving", 0, "");
store.transitionStage(id, "ready", 100, "");
const tid = store.upsertTranslationStart({ itemId: id, targetLang: "zh", model: "fixture", totalBatches: 1 });
store.saveTranslationBatch(
  tid,
  rows.map((r) => ({ ...r, sourceText: r.text, translatedText: "示例 " + r.seq + " 沿着小河走到山脚下。" })),
  1
);
store.finishTranslation(tid, "ready");
store.appendSegments(id, [{ startMs: 7200000, endMs: 7203000, text: "Next chapter." }]);
const longTitle =
  "A field guide to building reliable desktop apps with testable components and useful feedback";
const item = store.createItem({
  title: longTitle,
  platform: "youtube",
  externalId: "example1234",
  sourceUrl: "https://www.youtube.com/watch?v=example1234",
});
store.transitionStage(item.id, "resolving", 1, "解析");
store.transitionStage(item.id, "failed", 1, "导入失败", {
  code: "YOUTUBE_RATE_LIMITED",
  message: "HTTP 429",
  step: "获取字幕",
});
store.transitionStage(item.id, "resolving", 1, "解析");
store.updateMetadata(item.id, {
  author: "示例频道",
  durationSec: 3816,
  sourceLanguage: "en",
  transcriptSource: "subtitle",
  resolverStrategy: "youtube_ytdlp_sub",
});
store.replaceSegments(item.id, rows.slice(0, 1272));
const task = store.upsertTranslationStart({
  itemId: item.id,
  targetLang: "zh",
  model: "fixture",
  totalBatches: 16,
});
const entries = rows
  .slice(0, 1272)
  .map((r) => ({ ...r, sourceText: r.text, translatedText: "沿着小河走到山脚下。" + r.seq }));
store.saveTranslationBatch(task, entries.slice(0, 88), 1);
const failure = "翻译失败（未返回完整的目标语言译文）";
store.finishTranslation(task, "failed", failure);
store.transitionStage(item.id, "ready", 100, "文稿已保存，" + failure + "。可在笔记中单独重试。");
const { app } = createApp({
  store,
  clientDistDir: process.env.ECHONOTE_TEST_CLIENT ?? join(import.meta.dir, "../dist/preview"),
});
const svc = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch, idleTimeout: 100 });
const browser = await chromium.launch({
  executablePath:
    process.env.CHROME_PATH ??
    Bun.which("chromium") ??
    Bun.which("google-chrome") ??
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
});
try {
  const p = await browser.newPage({ viewport: { width: 1220, height: 860 }, reducedMotion: "reduce" });
  p.setDefaultTimeout(8000);
  await p.goto(svc.url.href);
  await p.getByText("长稿测试 · 样本", { exact: true }).first().click();
  await p.getByRole("button", { name: "双语对照", exact: true }).click();
  await p.getByText("示例 1 沿着小河走到山脚下。", { exact: true }).first().waitFor();
  const times: number[] = [];
  for (let i = 0; i < 12; i++) {
    const button = p.getByRole("button", { name: i % 2 === 0 ? "仅原文" : "双语对照", exact: true });
    const result = await button.evaluate(async (el) => {
      const t = performance.now();
      (el as HTMLElement).click();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return performance.now() - t;
    });
    assert.equal(
      await p.getByText("示例 1 沿着小河走到山脚下。", { exact: true }).first().isVisible(),
      !!(i % 2)
    );
    if (i > 1) times.push(result);
  }
  const timesSorted = [...times].sort((a, b) => a - b);
  console.log(JSON.stringify({ times, median: timesSorted[5] }));
  const btn = (name: string) => p.getByRole("button", { name, exact: true });
  await p.getByText("补译 1 段").waitFor();
  await p
    .getByText("Example 25 · We went to the riverside together.", { exact: true })
    .evaluate((el) => el.scrollIntoView({ block: "center" }));
  const current = p.locator("[data-seq='25']");
  const top = await current.evaluate((el) => el.getBoundingClientRect().top);
  await btn("仅译文").click();
  await p.getByText("示例 25 沿着小河走到山脚下。", { exact: true }).waitFor();
  assert.equal(await current.getByText(/Example 25/).count(), 0);
  assert.ok(Math.abs(top - (await current.evaluate((el) => el.getBoundingClientRect().top))) < 230);
  await btn("双语对照").click();
  const query = p.getByRole("searchbox", { name: "搜索原文或译文" });
  await query.fill("示例 68 沿");
  await p.getByText("共 1 段").waitFor();
  await btn("仅原文").click();
  await p.getByText("Example 68 · We went to the riverside together.").waitFor();
  await btn("双语对照").click();
  assert.equal(await query.inputValue(), "示例 68 沿");
  await query.fill("Next chapter");
  await p.getByText("待翻译", { exact: true }).waitFor();
  await p.locator("summary").filter({ hasText: "历史版本" }).click();
  await p.getByRole("button", { name: /当前版本/ }).click();
  await p.getByRole("dialog").waitFor();
  assert.equal(
    await p
      .getByRole("dialog")
      .getByText(/Next chapter/)
      .count(),
    0
  );
  await p.keyboard.press("Escape");
  await query.fill("");
  await p.locator("summary").filter({ hasText: "历史版本" }).click();
  await p
    .locator("main .overflow-y-auto")
    .first()
    .evaluate((el) => (el.scrollTop = 0));
  const dir = join(import.meta.dir, "artifacts", "preview");
  mkdirSync(dir, { recursive: true });
  await p.waitForTimeout(300);
  await p.screenshot({ path: join(dir, "reader.png") });
  await p.setViewportSize({ width: 375, height: 810 });
  await btn("下一页").click();
  await p.locator("[data-seq='81']").waitFor();
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), 375);
  await p.setViewportSize({ width: 1432, height: 920 });
  await p.getByText(longTitle, { exact: true }).first().click();
  await btn("仅译文").click();
  await btn("补译 1184 段").waitFor();
  await p.waitForTimeout(300);
  await p.screenshot({ path: join(dir, "reader-tasks.png") });
  const pageBody = p.locator("body");
  assert.doesNotMatch(
    await pageBody.innerText(),
    /翻译失败|导入失败记录|翻译与精校会使用|查看翻译模型|配置翻译模型/
  );
  assert.equal(await btn("定位播放").count(), 0);
  const taskDialog = p.getByRole("dialog", { name: "任务详情" });
  await btn("任务详情").focus();
  await p.keyboard.press("Enter");
  await taskDialog.getByText(failure, { exact: true }).waitFor();
  assert.equal(await taskDialog.getByText(/翻译失败/).count(), 1);
  await p.screenshot({ path: join(dir, "reader-details.png") });
  await taskDialog.getByText("YOUTUBE_RATE_LIMITED").waitFor();
  await p.keyboard.press("Escape");
  await taskDialog.waitFor({ state: "hidden" });
  assert.equal(await btn("任务详情").evaluate((el) => el === document.activeElement), true);
  await btn("模型设置").click();
  await p
    .getByRole("dialog", { name: "模型设置" })
    .getByText(/翻译与精校会使用/)
    .waitFor();
  await p.screenshot({ path: join(dir, "reader-models.png") });
  await btn("关闭模型设置").click();
  await btn("导出全文").focus();
  await p.keyboard.press("Enter");
  await btn("复制全文").waitFor();
  await p.keyboard.press("Escape");
  assert.equal(await btn("复制全文").isVisible(), false);
  for (const ext of ["srt", "vtt"]) {
    await btn("导出全文").click();
    const [download] = await Promise.all([
      p.waitForEvent("download"),
      p.getByTitle("导出仅译文 ." + ext).click(),
    ]);
    const data = await Bun.file(await download.path()).text();
    assert.match(data, /沿着小河走到山脚下。88/);
    assert.doesNotMatch(data, /Example 1 ·/);
    assert.ok(download.suggestedFilename().endsWith("." + ext));
  }
  await btn("下一页").click();
  await p.locator("[data-seq='81']").waitFor();
  await p.emulateMedia({ colorScheme: "dark" });
  await p.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  for (const width of [1024, 768, 640, 410, 375, 320]) {
    await p.setViewportSize({ width, height: 810 });
    await p.getByRole("combobox", { name: "翻译或精校" }).selectOption("zh");
    const overflow = await p.evaluate(() =>
      [
        ...document.querySelectorAll(
          "main, main header, main section, main [role=group], main nav, main button"
        ),
      ]
        .filter((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2)
        .map((el) => el.getAttribute("aria-label") || el.tagName)
    );
    assert.deepEqual(overflow, [], "横向溢出 " + width + " " + overflow.join(","));
    if (width === 375) {
      await p.waitForTimeout(300);
      await p.screenshot({ path: join(dir, "reader-mobile-dark.png") });
    }
  }
  const retried = store.upsertTranslationStart({
    itemId: item.id,
    targetLang: "zh",
    model: "fixture",
    totalBatches: 1,
  });
  store.saveTranslationBatch(retried, entries, 1);
  store.finishTranslation(retried, "ready");
  store.updateSettings({
    llmProvider: "openai_compatible",
    llmBaseUrl: "http://127.0.0.1:1/v1",
    llmModel: "fixture",
    llmApiKey: "demo-only",
  });
  for (const n of [1, 2, 3])
    store.createSummaryVersion({
      itemId: item.id,
      preset: "deep-notes",
      title: "样本版本" + n,
      instruction: "总结全文",
      content: "第" + n + "份示例总结",
      model: "fixture-notes",
    });
  await p.setViewportSize({ width: 1220, height: 860 });
  await p.reload();
  await p.getByText(longTitle, { exact: true }).first().click();
  await btn("任务详情").click();
  await taskDialog.getByText("YOUTUBE_RATE_LIMITED").waitFor();
  assert.doesNotMatch(await taskDialog.innerText(), /翻译失败/);
  await btn("关闭任务详情").click();
  await p.getByRole("tab", { name: "AI 总结" }).click();
  await p.getByText("第3份示例总结").waitFor();
  assert.doesNotMatch(await pageBody.innerText(), /fixture-notes/);
  const remove = p.getByTitle("删除此版本");
  await p.getByRole("button", { name: /^v2/ }).click();
  await remove.click();
  const removal = p.getByRole("dialog", { name: "删除这个总结版本？" });
  await removal.getByText(/v2 · 样本版本2/).waitFor();
  await p.keyboard.press("Escape");
  await removal.waitFor({ state: "hidden" });
  assert.equal(store.getItemDetail(item.id)?.summaries.length, 3);
  await remove.click();
  await removal.getByRole("button", { name: "确认删除" }).click();
  await removal.waitFor({ state: "hidden" });
  await p.getByText("第3份示例总结").waitFor();
  assert.deepEqual(store.getItemDetail(item.id)?.summaries.map((s) => s.versionNumber), [3, 1]);
  await btn("按需求重新生成").click();
  const next = p.getByRole("button", { name: /生成 v\d+ 总结稿/ });
  await next.waitFor();
  assert.equal((await next.innerText()).trim(), "生成 v4 总结稿");
  await p.getByText(/将生成新版本（v4）/).waitFor();
  await btn("按需求重新生成").click();
  await remove.click();
  await removal.getByRole("button", { name: "确认删除" }).click();
  await removal.waitFor({ state: "hidden" });
  await p.getByText("第1份示例总结").waitFor();
  assert.equal(store.getItemDetail(item.id)?.summaries.length, 1);
  assert.equal(store.getItemDetail(item.id)?.segments.length, 1272);
  console.log("PASS 长稿切换、追加缺译、保留搜索、分页、历史、任务与模型入口、导出、恢复及删除确认");
} finally {
  await browser.close();
  svc.stop(true);
  store.close();
  rmSync(tmp, { recursive: true, force: true });
}
