import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createApp } from "../server/app";
import { EchoNoteStore } from "../server/db/store";

const clientDistDir = process.env.ECHONOTE_TEST_CLIENT ?? join(import.meta.dir, "../dist/preview");
assert.ok(existsSync(join(clientDistDir, "index.html")), "请先运行 bun run build:preview");
const browser = await chromium.launch({
  executablePath:
    process.env.CHROME_PATH ??
    Bun.which("chromium") ??
    Bun.which("google-chrome") ??
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
});
const scratch = mkdtempSync(join(tmpdir(), "echonote-library-"));
const store = new EchoNoteStore(join(scratch, "library.db"));
const { app } = createApp({ store, clientDistDir });
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });
try {
  const title = "城市漫步 · 海边车站的清晨";
  const add = (name: string) =>
    store.importSubtitles(name, [{ startMs: 0, endMs: 35000, seq: 1, text: "安静的海港" }], "zh");
  const note = add(title);
  store.updateMetadata(note.id, { author: "城市漫步" });
  for (let i = 1; i <= 10; i++) add("读书会 第 " + i + " 期");
  const recent = add("周五访谈");
  const page = await browser.newPage({
    viewport: { width: 1260, height: 800 },
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let deletes = 0;
  page.on("request", (req) => {
    if (req.method() === "DELETE") deletes++;
  });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const actions = (name: string) => button("更多操作 · " + name);
  const menuItem = (name: string) => page.getByRole("menuitem", { name, exact: true });
  const archive = page.getByRole("button", { name: /^已归档/ });
  const library = page.getByRole("button", { name: /^资料库/ });
  const search = page.getByPlaceholder("搜索标题、文稿、译文或总结").filter({ visible: true });
  const dialog = page.getByRole("dialog", { name: "删除这条笔记？" });
  const shot = async (name: string) => {
    if (process.env.ECHONOTE_TEST_SHOTS)
      await page.screenshot({ path: join(process.env.ECHONOTE_TEST_SHOTS, name + ".png") });
  };
  await page.goto(server.url.href);
  await actions(title).click();
  await menuItem("置顶").waitFor();
  const box = await page.getByRole("menu").boundingBox();
  assert.ok(box && box.y >= 0 && box.y + box.height <= 800);
  await shot("menu");
  await menuItem("置顶").click();
  await page.getByTitle("已置顶").first().waitFor();
  await page
    .getByTitle("已置顶")
    .first()
    .evaluate((element) => {
      const rect = element.getBoundingClientRect();
      if (rect.top < 0 || rect.bottom > window.innerHeight) throw new Error("置顶后笔记仍在视口外");
    });
  await page.reload();
  await actions(title).waitFor();
  const first = page.getByRole("button", { name: /^更多操作/ }).first();
  assert.equal(await first.getAttribute("aria-label"), "更多操作 · " + title);
  await page.getByText(title, { exact: true }).first().click();
  await page.getByRole("heading", { name: title, exact: true }).waitFor();
  await shot("pinned");
  await actions(title).click();
  await menuItem("取消置顶").waitFor();
  await menuItem("归档").click();
  await actions(title).waitFor({ state: "hidden" });
  assert.equal(store.getItemDetail(note.id)?.libraryState, "archived");
  assert.ok(await page.getByRole("heading", { name: title, exact: true }).isVisible());

  await search.fill("城市漫步");
  await page.getByText("没有匹配的笔记").first().waitFor();
  await archive.click();
  await actions(title).click();
  await menuItem("取消归档").click();
  await actions(title).waitFor({ state: "hidden" });
  await library.click();
  await actions(title).waitFor();
  assert.equal(await search.inputValue(), "城市漫步");
  assert.equal(await page.getByTitle("已置顶").count(), 0);
  await actions(title).focus();
  await page.keyboard.press("Enter");
  await menuItem("置顶").waitFor();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await dialog.waitFor();
  await shot("delete");
  assert.ok(await button("取消").evaluate((node) => node === document.activeElement));
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.ok(await actions(title).evaluate((node) => node === document.activeElement));
  await actions(title).click();
  await menuItem("删除笔记").click();
  await button("取消").click();
  assert.equal(deletes, 0);
  await search.clear();
  await actions(recent.title).waitFor();
  await button("切换深色外观").click();
  await page.setViewportSize({ width: 375, height: 720 });
  await button("打开资料库").click();
  await actions(recent.title).click();
  await shot("menu-mobile");
  await menuItem("归档").click();
  await actions(recent.title).waitFor({ state: "hidden" });
  await archive.click();
  await actions(recent.title).click();
  await menuItem("删除笔记").click();
  await dialog.waitFor();
  await shot("delete-mobile");
  assert.ok((await dialog.innerText()).includes(recent.title));
  await page.route(
    "**/api/items/" + recent.id,
    (route) => route.fulfill({ status: 503, json: { error: { message: "操作暂时不可用" } } }),
    { times: 1 }
  );
  await button("确认删除").click();
  await dialog.getByText("操作暂时不可用").waitFor();
  assert.equal(store.getItemDetail(recent.id)?.libraryState, "archived");
  await button("确认删除").click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(deletes, 2);
  assert.equal(store.getItemDetail(recent.id), null);
  assert.equal(store.getItemDetail(note.id)?.segments.length, 1);
  await button("关闭侧边栏").click();
  await button("关闭侧边栏").waitFor({ state: "hidden" });
  await page.getByRole("heading", { name: title, exact: true }).waitFor();
  await button("新建笔记").click();
  await button("打开示例文稿").click();
  await page.getByRole("heading", { name: /城市的声音地图/ }).waitFor();
  await button("打开资料库").click();
  await page.getByRole("button", { name: /^更多操作.*城市的声音地图/ }).waitFor();
  assert.equal(await library.getAttribute("aria-pressed"), "true");
  await actions(title).click();
  await menuItem("归档到文件夹").click();
  const folderName = page.getByRole("textbox", { name: "文件夹名称" });
  await button("使用节目名").click();
  assert.equal(await folderName.inputValue(), "城市漫步");
  await shot("folder-mobile");
  await folderName.press("Enter");
  await actions(title).waitFor({ state: "hidden" });
  await archive.click();
  await actions(title).waitFor();
  const filter = page.getByRole("combobox", { name: "筛选归档文件夹" });
  await filter.selectOption({ label: "城市漫步" });
  await shot("archive-mobile");
  assert.ok(store.getItemDetail(note.id)?.folderId);
  await button("关闭侧边栏").click();
  await page.setViewportSize({ width: 1260, height: 800 });
  await page.reload();
  await archive.click();
  await filter.selectOption({ label: "城市漫步" });
  await actions(title).waitFor();
  await button("重命名文件夹").click();
  await folderName.fill("海岸故事");
  await folderName.press("Enter");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await button("新建文件夹").click();
  await folderName.fill("海岸故事");
  await folderName.press("Enter");
  await page.getByRole("alert").waitFor();
  await folderName.fill("旅行");
  await folderName.press("Enter");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await actions(title).waitFor({ state: "hidden" });
  await filter.selectOption({ label: "海岸故事" });
  await actions(title).click();
  await menuItem("移动到文件夹").click();
  await page.getByRole("combobox", { name: "归档位置" }).selectOption({ label: "旅行" });
  await button("确认移动").click();
  await actions(title).waitFor({ state: "hidden" });
  await filter.selectOption({ label: "旅行" });
  await actions(title).waitFor();
  await shot("archive");
  await button("删除文件夹").click();
  await page.keyboard.press("Escape");
  await button("删除文件夹").click();
  await button("确认删除").click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await filter.selectOption({ label: "未分类" });
  await actions(title).waitFor();
  assert.equal(store.getItemDetail(note.id)?.libraryState, "archived");
  assert.equal(store.getItemDetail(note.id)?.folderId, null);
  assert.deepEqual(errors, []);
  console.log("PASS 置顶、归档搜索与恢复、删除确认、按节目和主题归档、跨文件夹移动、重命名与删除文件夹保留笔记");
} finally {
  await browser.close();
  server.stop(true);
  store.close();
  rmSync(scratch, { recursive: true, force: true });
}
