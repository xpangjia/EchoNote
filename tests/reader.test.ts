import { test, expect } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "../server/app";
import { EchoNoteStore } from "../server/db/store";
import { readSubtitles } from "../server/services/subtitles";
import { trustedAddress, fetchMedia, storeMedia } from "../server/services/media-access";
import { parseMediaUrl } from "../shared/url-parser";

const segments = [
  { seq: 1, startMs: 234, endMs: 1200, text: "Begin 100% & <more>." },
  { seq: 2, startMs: 3600789, endMs: 3601123, text: "A bird sang." },
];

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "en-read-"));
  const store = new EchoNoteStore(join(dir, "test.db"));
  const { app } = createApp({ store, autoStartPipeline: false });
  const id = store.importSubtitles("Sample", segments, "en").id;
  const job = store.upsertTranslationStart({ itemId: id, model: "test", targetLang: "zh", totalBatches: 1 });
  store.saveTranslationBatch(
    job,
    segments.map(({ text, ...r }) => ({
      ...r,
      sourceText: text,
      translatedText: r.seq === 1 ? "开始。" : "鸟儿唱歌。",
    })),
    1
  );
  store.finishTranslation(job, "ready");
  store.createSummaryVersion({
    itemId: id,
    model: "test",
    title: "摘要",
    instruction: "",
    content: "野外笔记",
    preset: "deep-notes",
  });
  store.appendSegments(id, [{ startMs: 3602000, endMs: 3603000, text: "The end." }]);
  return {
    dir,
    store,
    app,
    id,
    [Symbol.dispose]() {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("全文检索含主稿、当前译文与总结，隐藏失配的旧译，百分号按字面匹配", () => {
  using ctx = fixture();
  const { store, id } = ctx;
  for (const term of ["野外笔记", "鸟儿", "a BIRD", "100%"]) expect(store.listItems(term)[0]?.id).toBe(id);
  expect(store.listItems("10%")).toHaveLength(0);
  store.replaceSegments(id, [segments[0]!, { ...segments[1]!, text: "Now a river." }]);
  expect(store.listItems("鸟儿")).toHaveLength(0);
  expect(store.listItems("开始")).toHaveLength(1);
  expect(store.getItemDetail(id)?.summaries[0]?.stale).toBe(true);
});

test("两段翻译后追加第三段，三视图与两种字幕格式均保留完整时间轴", async () => {
  using ctx = fixture();
  for (const format of ["srt", "vtt"])
    for (const mode of ["source", "bilingual", "translated"]) {
      const res = await ctx.app.request(
        "/api/items/" + ctx.id + "/export?type=transcript&lang=zh&mode=" + mode + "&format=" + format
      );
      const rows = readSubtitles(await res.arrayBuffer());
      expect(rows.length).toBe(3);
      expect(rows[1]?.startMs).toBe(3600789);
      expect(rows[0]?.text.includes(segments[0]!.text)).toBe(mode !== "translated");
      expect(rows[0]?.text.includes("开始。")).toBe(mode !== "source");
      expect(rows[2]?.text.includes("待翻译")).toBe(mode !== "source");
    }
});

test("跨端口写入、陈旧的模型授权、暂不提供的解析均在发出请求前停止", async () => {
  using ctx = fixture();
  const host = "127.0.0.1:12345";
  const previous = ctx.store.getPublicSettings().revision!;
  ctx.store.updateSettings({ translationProvider: "ollama", translationModel: "placeholder" });
  const options = { method: "POST", body: JSON.stringify({ targetLang: "zh" }) };
  const path = "/api/items/" + ctx.id + "/translations";
  expect(
    (await ctx.app.request(path, { ...options, headers: { host, origin: "http://127.0.0.1:9999" } })).status
  ).toBe(403);
  expect(
    (
      await ctx.app.request(path, {
        ...options,
        headers: { host, origin: "http://" + host, "X-EchoNote-Revision": previous },
      })
    ).status
  ).toBe(409);
  expect(
    (
      await ctx.app.request("/api/items", {
        method: "POST",
        body: JSON.stringify({ input: "https://v.douyin.com/sample/" }),
      })
    ).status
  ).toBe(403);
  expect(ctx.store.listItems()).toHaveLength(1);
  expect(parseMediaUrl("https://notyoutube.com/watch?v=example1234").ok).toBe(false);
});

test("下载只接受指定平台 HTTPS，从流中限制实际长度，异常清理未完成文件", async () => {
  using ctx = fixture();
  for (const u of [
    "http://x.xyzcdn.net/a",
    "https://xyzcdn.net:999/data",
    "https://name" + "@xyzcdn.net/a",
    "https://xyzcdn.net.example.org",
  ]) {
    expect(trustedAddress(new URL(u), ["xyzcdn.net"])).toBe(false);
  }
  await expect(fetchMedia("youtube", "https://127.0.0.1/a")).rejects.toThrow("允许范围");
  const dst = join(ctx.dir, "sample.mp3");
  const media = () => new Response("sample", { headers: { "content-type": "audio/mpeg" } });
  await expect(storeMedia(media(), dst, 2)).rejects.toThrow("大小限制");
  expect(readdirSync(ctx.dir).filter((n) => n.includes("sample"))).toHaveLength(0);
  await storeMedia(media(), dst);
  expect(await Bun.file(dst).text()).toBe("sample");
});

test("清缓存仅移除已完成的下载音轨，拒绝越界路径并保留正文", async () => {
  using ctx = fixture();
  const { store, app } = ctx;
  const { id } = store.createItem({ platform: "youtube", sourceUrl: "", externalId: null });
  const dir = join(store.audioRoot, id),
    file = join(dir, "source.m4a");
  mkdirSync(dir);
  writeFileSync(file, "audio");
  store.updateMetadata(id, { durationSec: 400, localAudioPath: file });
  store.transitionStage(id, "resolving", 0, "");
  store.replaceSegments(id, segments.slice(0, 1));
  store.transitionStage(id, "ready", 100, "");
  expect(store.ownsAudio(ctx.id, file)).toBe(false);
  const del = () => app.request("/api/items/" + id + "/audio-cache", { method: "DELETE" });
  expect((await del()).status).toBe(409);
  store.saveMediaChunk(id, [], 400);
  expect((await del()).status).toBe(200);
  expect(existsSync(file)).toBe(false);
  expect(store.getItemDetail(id)?.segments.length).toBe(1);
});

test("带时间的粘贴稿可作为 VTT 补入，保留独立朗读与特殊字符", async () => {
  const { pastedTranscriptVtt } = await import("../shared/reader");
  const vtt = pastedTranscriptVtt("0:00\r\n甲 & 乙\n下一行\n0:04 同一句。\n[1:02:03] 同一句。");
  const rows = readSubtitles(await new Response(vtt).arrayBuffer());
  expect(rows).toEqual([
    { seq: 1, startMs: 0, endMs: 4000, text: "甲 & 乙 下一行" },
    { seq: 2, startMs: 4000, endMs: 3723000, text: "同一句。" },
    { seq: 3, startMs: 3723000, endMs: 3726000, text: "同一句。" },
  ]);
  for (const invalid of [
    "",
    "复制内容",
    "0:06\n0:10 一句",
    "0:08 第一行\n0:07 第二行",
    "0:00 第一行\n0:65 错误",
    "00:12",
  ]) {
    expect(() => pastedTranscriptVtt(invalid)).toThrow();
  }
});
