import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createApp } from "../server/app";
import { EchoNoteStore } from "../server/db/store";
import { renderPdf } from "../server/services/pdf-renderer";
import { pdfHtml } from "../server/services/pdf-template";
import { pdfOptions } from "../shared/pdf";

const lines = [
  [
    "The rain stopped at six. For another minute, the roof kept raining.",
    "六点，雨停了。此后的一分钟里，屋顶还在下雨。",
  ],
  [
    "I put the recorder on the stone step and waited for the last drop to hit the little metal sign.",
    "我把录音机搁在石阶上，等最后一滴水落在门口那块小铁牌上。",
  ],
  [
    "A bicycle went by. You could hear the wheels parting the water before the bell rang.",
    "一辆自行车从身边经过。铃声响起之前，先听见轮胎划开积水的声音。",
  ],
  [
    "Across the street the baker raised the shutter halfway and ducked under it.",
    "街对面的面包师把卷帘门拉到一半，低头钻了出来。",
  ],
  [
    "He always pauses there to see if the ferry has left. Today he could hear it.",
    "他总会站在那里，看看渡船开了没有。今天，他听见了。",
  ],
  [
    "We followed the sound down to the river. The market stalls were still wrapped in blue canvas.",
    "我们循着声音走到河边。早市的摊位还裹着蓝色帆布。",
  ],
  [
    "One corner came loose. It snapped twice in the wind, like two hands clapping in an empty room.",
    "一角帆布松开了，在风里啪地响了两声，像有人在空屋里拍了两下手。",
  ],
  [
    "On the way back I made a second recording from the same step. This time, the street was full of voices.",
    "回程时，我在同一级石阶上又录了一遍。这一次，街上满是说话声。",
  ],
  [
    "Somewhere underneath all those voices, the little sign was still ringing.",
    "仔细听，在那些人声底下，小铁牌还在响。",
  ],
  [
    "Tomorrow, try standing still for a minute. Which sound tells you that your street is awake?",
    "明天清晨，试着在原地站一分钟。你住的那条街，是从哪一声开始醒来的？",
  ],
];

const tmp = mkdtempSync(join(tmpdir(), "echonote-print-"));
const dest = process.env.ECHONOTE_PDF_PROOF ?? tmp;
mkdirSync(dest, { recursive: true });
const store = new EchoNoteStore(join(tmp, "temporary.db"));
const title = "雨停之后，城市还会响多久？";
const { id } = store.createItem({
  platform: "xiaoyuzhou",
  title,
  externalId: null,
  sourceUrl: "",
});
store.transitionStage(id, "resolving", 5, "");
store.updateMetadata(id, {
  author: "声音散步 · 清晨篇",
  durationSec: 100,
  sourceLanguage: "en",
  transcriptSource: "whisper_local",
  shownotesHtml:
    "<p>清晨六点，一场阵雨刚过。我们从面包店门口出发，沿着一条小街走到渡口，再回到原来的石阶。两段在同一地点录下的声音，隔着一座早市。</p>",
});
const rows = lines.map(([text], i) => ({
  seq: i + 1,
  startMs: i * 10000,
  endMs: (i + 1) * 10000,
  text: text!,
}));
store.replaceSegments(id, rows);
const job = store.upsertTranslationStart({ itemId: id, targetLang: "zh", model: "fixture", totalBatches: 1 });
store.saveTranslationBatch(
  job,
  rows.map(({ text, ...row }, i) => ({
    ...row,
    sourceText: text,
    translatedText: lines[i]![1]!,
  })),
  1
);
store.finishTranslation(job, "ready");
store.createSummaryVersion({
  itemId: id,
  title: "清晨的街道",
  preset: "deep-notes",
  instruction: "",
  model: "fixture",
  content: [
    "雨已经停了，屋檐、轮胎和松动的帆布还在发出与雨有关的声响。这段散步录音里，**同一块小铁牌响了两次**，一次清晰，一次藏在人声里。",
    "### 三处值得回听的声音",
    "- **00:10 石阶**　水滴打在铁牌上，能听出相邻两滴之间的距离。\n- **00:40 面包店**　渡船开走的声音传到街对面，面包师停下来听。\n- **01:20 回到原点**　摊贩和行人填满了街道，小铁牌退到了远处。",
    "> 你住的那条街，是从哪一声开始醒来的？",
  ].join("\n\n"),
});
store.transitionStage(id, "ready", 100, "");
const { app } = createApp({
  store,
  clientDistDir: process.env.ECHONOTE_TEST_CLIENT ?? join(import.meta.dir, "../dist/preview"),
});
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch, idleTimeout: 100 });
const browser = await chromium.launch({
  executablePath:
    process.env.CHROME_PATH ??
    Bun.which("google-chrome") ??
    Bun.which("chromium") ??
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
});
try {
  const page = await browser.newPage({ viewport: { width: 1240, height: 840 } });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(15000);
  await page.goto(server.url.href);
  await page.getByText(title, { exact: true }).first().click();
  await page.getByPlaceholder("搜索原文或译文").fill("bicycle");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog", { name: "导出 PDF" });
  const checkbox = (name: string) => dialog.getByRole("checkbox", { name, exact: true });
  const open = async () => {
    await button("导出全文").click();
    await button("导出 PDF").click();
    await dialog.waitFor();
    for (const name of ["节目简介", "AI 总结", "音频文稿"]) assert(await checkbox(name).isChecked());
  };
  const save = async (label: string) => {
    const wait = page.waitForEvent("download", { timeout: 95000 });
    await button("下载 PDF").click();
    const file = await wait;
    assert.equal(file.suggestedFilename(), title + ".pdf");
    const path = join(dest, label + ".pdf");
    await file.saveAs(path);
    await dialog.waitFor({ state: "hidden" });
    const pdf = Bun.file(path);
    assert.equal(await pdf.slice(0, 5).text(), "%PDF-");
    const extract = Bun.which("pdftotext");
    if (!extract) return;
    const result = Bun.spawnSync([extract, "-layout", path, "-"]);
    assert.equal(result.exitCode, 0);
    const text = result.stdout.toString().replace(/\s+/g, "");
    if (label === "summary") {
      assert(text.includes("三处值得回听"));
      assert(!text.includes("节目简介") && !text.includes("音频文稿"));
    } else {
      assert(text.includes("节目简介") && text.includes("AI总结") && text.includes("音频文稿"));
      assert(text.includes("屋顶还在下雨") && text.includes("明天清晨"));
      assert.equal(text.includes("Therainstoppedatsix"), label === "bilingual");
    }
  };
  await open();
  assert.equal(await dialog.getByRole("button", { name: "仅译文" }).getAttribute("aria-pressed"), "true");
  if (process.env.ECHONOTE_PDF_PROOF) await dialog.screenshot({ path: join(dest, "dialog.png") });
  await save("translated");
  await open();
  await dialog.getByRole("button", { name: "双语对照" }).click();
  await save("bilingual");
  await page.setViewportSize({ width: 375, height: 740 });
  await page.getByRole("tab", { name: /AI 总结/ }).click();
  await button("导出 PDF").click();
  await dialog.waitFor();
  assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  if (process.env.ECHONOTE_PDF_PROOF) await dialog.screenshot({ path: join(dest, "mobile.png") });
  for (const name of ["节目简介", "音频文稿", "AI 总结"]) await checkbox(name).uncheck();
  assert(await button("下载 PDF").isDisabled());
  await checkbox("AI 总结").check();
  await save("summary");
  const extract = Bun.which("pdftotext");
  if (extract) {
    const sample = store.importSubtitles(
      "长段落",
      [
        { seq: 1, startMs: 0, endMs: 1000, text: "开场" },
        { seq: 2, startMs: 1000, endMs: 120000, text: "潮声越过石阶。".repeat(420) + "收音结束。" },
      ],
      "zh"
    );
    const note = store.getItemDetail(sample.id)!;
    const html = pdfHtml(note, pdfOptions(note).initial);
    const path = join(tmp, "continued.pdf");
    await Bun.write(path, await renderPdf(html, new AbortController().signal));
    const result = Bun.spawnSync([extract, "-raw", path, "-"]);
    assert.equal(result.exitCode, 0);
    const pages = result.stdout.toString().trim().split("\f");
    assert(pages.length > 1 && pages[0]!.includes("潮声"));
    assert(pages.at(-1)!.includes("收音结束"));
    assert.equal(pages.join("").replace(/\s/g, "").split("潮").length - 1, 420);
  }
  assert.deepEqual(errors, []);
  console.log(
    "PASS PDF 全文、双语、仅总结和窄屏选择",
    Bun.which("pdftotext") ? "含正文核对" : "未安装 pdftotext，仅核对下载"
  );
} finally {
  await browser.close();
  server.stop(true);
  store.close();
  rmSync(tmp, { recursive: true, force: true });
}
