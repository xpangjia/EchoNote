import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "../server/app";
import { EchoNoteStore } from "../server/db/store";

const clientDistDir = process.env.ECHONOTE_TEST_CLIENT ?? join(import.meta.dir, "../dist/preview");
assert.ok(existsSync(join(clientDistDir, "index.html")), "先运行 bun run build:preview");
const scratch = mkdtempSync(join(tmpdir(), "echonote-preview-"));
const shots = join(import.meta.dir, "artifacts", "preview");
mkdirSync(shots, { recursive: true });
const store = new EchoNoteStore(join(scratch, "test.db"));
const calls: string[] = [];
const model = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    if (req.method === "GET") return new Response("", { status: 404 });
    assert.equal(new URL(req.url).pathname, "/v1/chat/completions");
    assert.equal(req.headers.get("authorization"), "Bearer demo-only");
    const body = (await req.json()) as { messages: { content: string }[] };
    const translation = body.messages[0]?.content.includes("译审");
    const testing = JSON.stringify(body).includes("就绪");
    calls.push(testing ? "test" : translation ? "translate" : "summary");
    const content = testing
      ? "就绪"
      : translation
        ? '[{"seq":1,"text":"A walk by the river."}]'
        : "这是一份模拟总结。";
    return Response.json({ choices: [{ message: { content } }] });
  },
});
const local = "http://127.0.0.1:" + model.port + "/v1";
store.updateSettings({ llmBaseUrl: local, whisperModelPath: join(scratch, "missing.bin") });
const { app } = createApp({ store, clientDistDir });
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch, idleTimeout: 60 });
const origin = server.url.origin;
const browser = await chromium
  .launch({
    headless: true,
    executablePath:
      process.env.CHROME_PATH ??
      Bun.which("chromium") ??
      Bun.which("google-chrome") ??
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  })
  .catch((e) => {
    server.stop(true);
    model.stop(true);
    store.close();
    rmSync(scratch, { recursive: true, force: true });
    throw e;
  });
try {
  const p = await browser.newPage({
    colorScheme: "light",
    viewport: { width: 1220, height: 875 },
    reducedMotion: "reduce",
  });
  p.setDefaultTimeout(5000);
  const errors: string[] = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    errors.push("unexpected external browser request");
    return route.abort();
  });
  const button = (name: string) => p.getByRole("button", { name, exact: true });
  const shot = async (name: string) => {
    await p.evaluate(() => document.fonts.ready);
    await p.waitForTimeout(350);
    await p.screenshot({ path: join(shots, name + ".png") });
    const overflow = await p.evaluate(() =>
      [...document.querySelectorAll("main,form,dialog,main>div,[role=dialog],body")]
        .filter((e) => e.clientWidth && e.scrollWidth - e.clientWidth > 2)
        .map((e) => e.tagName)
    );
    assert.deepEqual(overflow, []);
  };
  p.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text().slice(0, 200));
  });
  await p.goto(origin);
  await button("配置语音转写").waitFor();
  assert.equal(await p.isChecked("#auto-summary-check"), false);
  assert.equal(await p.isChecked("#auto-translate-check"), false);
  await shot("start");
  await p.fill("#media-url-input", "https://www.youtube.com/watch?v=example1234");
  await p.check("#auto-summary-check");
  await button("配置文字模型").click();
  await p.getByText("下载并打开 Ollama").waitFor();
  await p.getByText("ollama pull qwen2.5:7b").waitFor();
  await shot("guide");
  await button("重新检测").click();
  await p.getByText("本机检测已刷新").waitFor();
  await button("关闭设置").click();
  assert.match(await p.inputValue("#media-url-input"), /example1234/);
  await p.uncheck("#auto-summary-check");
  await button("配置语音转写").click();
  await p.getByText("ggml-small.bin", { exact: true }).waitFor();
  await button("关闭设置").click();
  await button("打开示例文稿").click();
  await p.getByText("共 3 段").waitFor();
  await p.getByPlaceholder(/搜索原文/).fill("卷帘门");
  await p.getByText("共 1 段").waitFor();
  await button("导出全文").click();
  const [download] = await Promise.all([p.waitForEvent("download"), p.getByTitle("导出仅原文 .md").click()]);
  assert.match(await Bun.file(await download.path()).text(), /水声/);
  assert.equal(await p.getByText("原始页面").count(), 0);
  await p.getByRole("tab", { name: "AI 总结" }).click();
  await button("配置文字模型").waitFor();
  await p.getByRole("tab", { name: "文稿" }).click();
  await button("双语对照").click();
  await button("模型设置").click();
  const settingsPanel = p.getByRole("dialog", { name: "模型设置" });
  await settingsPanel.getByText(/翻译与精校会使用/).waitFor();
  await settingsPanel.getByRole("button", { name: "配置翻译模型" }).click();
  await p.getByText("下载并打开 Ollama").waitFor();
  await button("关闭设置").click();
  await button("生成译文").click();
  await p.getByText("下载并打开 Ollama").waitFor();
  await button("关闭设置").click();
  await p.keyboard.press("Control+k");
  const upload = p.locator("input[accept*='srt']");
  await upload.setInputFiles({
    name: "本地.srt",
    mimeType: "text/plain",
    buffer: Buffer.from("1\n00:00:01,000 --> 00:00:04,400\n一条河边的散步路线。"),
  });
  await p.getByText("一条河边的散步路线。").waitFor();
  assert.equal(store.listItems().length, 2);
  assert.deepEqual(calls, []);
  await p.getByRole("tab", { name: "AI 总结" }).click();
  await button("配置文字模型").first().click();
  await button("OpenAI").click();
  await p.getByLabel("文字服务地址").fill(local);
  await p.getByLabel("文字模型名称", { exact: true }).fill("test-chat");
  await p.getByLabel("文字服务 API Key").fill("demo-only");
  await button("测试文字模型").click();
  await p.getByText(/已收到 test-chat 的文字回复/).waitFor();
  await button("保存配置").click();
  await p.getByRole("button", { name: /生成 v1 总结稿/ }).click();
  await p.getByText("这是一份模拟总结。").waitFor();
  await p.getByRole("tab", { name: "文稿" }).click();
  await button("双语对照").click();
  await button("生成译文").click();
  await p.getByText("A walk by the river.").waitFor();
  assert.deepEqual(calls, ["test", "summary", "translate"]);
  await p.reload();
  await button("打开示例文稿").waitFor();
  await p.getByRole("button", { name: "切换深色外观" }).click();
  await shot("dark");
  await p.getByRole("button", { name: "切换浅色外观" }).click();
  await p.setViewportSize({ width: 375, height: 810 });
  await shot("mobile");
  await button("配置语音转写").click();
  await p.getByText("ggml-small.bin", { exact: true }).waitFor();
  await shot("mobile-settings");
  await button("关闭设置").click();
  await button("打开示例文稿").click();
  await p.getByText("共 3 段").waitFor();
  await shot("mobile-transcript");
  const failed = store.createItem({
    platform: "youtube",
    sourceUrl: "https://www.youtube.com/watch?v=example1234",
    externalId: "example1234",
  });
  store.transitionStage(failed.id, "resolving", 10, "解析链接");
  store.transitionStage(failed.id, "failed", 10, "获取字幕失败", {
    code: "YOUTUBE_RATE_LIMITED",
    message: "获取字幕时平台限制了访问频率（HTTP 429）。请按平台要求等待。",
    step: "获取字幕",
  });
  await p.setViewportSize({ width: 1220, height: 875 });
  await p.reload();
  await p.getByText("失败", { exact: true }).first().click();
  await button("手动重试").waitFor();
  assert.equal(
    await p
      .getByText(/HTTP 429/)
      .first()
      .isVisible(),
    false
  );
  assert.equal(
    await p
      .getByText(/导入失败记录/)
      .first()
      .isVisible(),
    false
  );
  await button("任务详情").click();
  const details = p.getByRole("dialog", { name: "任务详情" });
  await details.getByText(/HTTP 429/).waitFor();
  await details.getByText(/导入失败记录/).waitFor();
  await p.keyboard.press("Escape");
  await details.waitFor({ state: "hidden" });
  assert.equal(await p.getByText(/正在解析链接/).count(), 0);
  await shot("youtube-429");
  await p.setViewportSize({ width: 375, height: 810 });
  await shot("mobile-429");
  const chooser = p.waitForEvent("filechooser");
  await button("导入本地字幕").click();
  await (
    await chooser
  ).setFiles({
    name: "声音地图.vtt",
    mimeType: "text/vtt",
    buffer: Buffer.from("WEBVTT\n\n00:00:00.000 --> 00:00:01.500\n雨后的小巷。\n"),
  });
  await p.locator("[data-seq]").filter({ hasText: "雨后的小巷。" }).waitFor();
  await p.locator("main header").getByText("本地字幕", { exact: true }).waitFor();
  assert.equal(await p.getByText(/HTTP 429/).count(), 0);
  await button("任务详情").click();
  await details.getByText("YOUTUBE_RATE_LIMITED").waitFor();
  await button("关闭任务详情").click();
  assert.equal(store.getItemDetail(failed.id)?.segments[0]?.text, "雨后的小巷。");
  assert.deepEqual(calls, ["test", "summary", "translate"]);
  assert.deepEqual(errors, []);
  console.log(
    "PASS 首次启动、模型引导、离线样例、搜索与导出、SRT、独立总结与翻译、移动版、YouTube 限流后原笔记补字幕",
    calls
  );
} finally {
  await browser.close();
  server.stop(true);
  model.stop(true);
  store.close();
  rmSync(scratch, { recursive: true, force: true });
}
