import { expect, test, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseMediaUrl } from "../shared/url-parser";
import { createApp } from "../server/app";
import { EchoNoteStore } from "../server/db/store";
import { resolveMediaMetadata } from "../server/adapters/platforms/resolver";

const url = "https://weixin.qq.com/sph/Example123";
const preview = "https://channels.weixin.qq.com/finder-preview/pages/sph?id=Example123";

test("微信视频号分享文字和预览链接规范化，拒绝伪装域名和附加路径", () => {
  for (const input of [url, preview, "转发 " + url + "?share=ignore。", preview + "&source=foo"]) {
    expect(parseMediaUrl(input)).toMatchObject({
      ok: true,
      value: { platform: "wechat", externalId: "Example123", normalizedUrl: url },
    });
  }
  for (const input of [
    url + "/x",
    url.replace("qq.com", "qq.com.example.org"),
    url + "%2fa",
    url.replace("weixin", "user@weixin"),
    preview.replace("id=", "no="),
  ]) {
    expect(parseMediaUrl(input).ok).toBe(false);
  }
});

const network: { fetch: (input: RequestInfo | URL, options?: RequestInit) => Promise<Response> } = globalThis;
function mockPreview(videoUrl?: string) {
  return spyOn(network, "fetch").mockImplementation(async (input, options) => {
    expect(String(input)).toBe("https://channels.weixin.qq.com/finder-preview/api/feed/get_feed_info");
    expect(new Headers(options?.headers).has("cookie")).toBe(false);
    expect(JSON.parse(String(options?.body)).shortUri).toBe("Example123");
    return Response.json({
      errCode: 0,
      data: {
        authorInfo: { nickname: "晨光电台" },
        feedInfo: {
          description: "山中的一天\n<iframe>示例</iframe>",
          coverUrl: "https://finder.video.qq.com/cover.jpg",
          videoUrl,
        },
      },
    });
  });
}

test("只有预览信息也保留视频号笔记，可在原笔记补充字幕，不尝试转写封面或调用文字模型", async () => {
  const dir = mkdtempSync(join(tmpdir(), "echonote-share-"));
  const store = new EchoNoteStore(join(dir, "temporary.db"));
  const { app, orchestrator } = createApp({ store });
  const upstream = mockPreview("https://example.org/untrusted.mp4");
  try {
    const created = await app.request("/api/items", {
      method: "POST",
      body: JSON.stringify({ input: preview, autoTranslate: true, autoSummarize: true }),
    });
    expect(created.status).toBe(201);
    const id = (await created.json()).item.id;
    for (let i = 0; i < 80 && orchestrator.isRunning(id); i++) await Bun.sleep(10);
    const item = store.getItemDetail(id)!;
    expect(item).toMatchObject({
      stage: "awaiting_media",
      author: "晨光电台",
      title: "山中的一天",
      sourceUrl: url,
      hasAudio: false,
      audioUrl: null,
      segmentCount: 0,
      importFailures: [],
      summaries: [],
      translations: [],
    });
    expect(item.shownotesHtml).not.toContain("<iframe>");
    expect(upstream).toHaveBeenCalledTimes(1);
    const attach = () =>
      app.request("/api/subtitles?itemId=" + id + "&name=example.vtt", {
        method: "POST",
        body: "WEBVTT\n\n00:00:00.000 --> 00:00:03.000\n真实字幕。\n",
      });
    expect((await attach()).status).toBe(200);
    expect(store.getItemDetail(id)).toMatchObject({
      stage: "ready",
      author: "晨光电台",
      title: "山中的一天",
      sourceUrl: url,
      segmentCount: 1,
      transcriptSource: "subtitle",
    });
    expect((await attach()).status).toBe(409);
  } finally {
    upstream.mockRestore();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("代理接受视频号的 image/jpg 封面并返回标准 JPEG 类型", async () => {
  const dir = mkdtempSync(join(tmpdir(), "echonote-cover-"));
  const store = new EchoNoteStore(join(dir, "temporary.db"));
  const { app } = createApp({ store });
  const upstream = spyOn(network, "fetch").mockResolvedValue(
    new Response(new Uint8Array([255, 216, 255, 217]), { headers: { "Content-Type": "image/jpg" } })
  );
  try {
    const res = await app.request("/api/proxy/image?url=https://finder.video.qq.com/cover.jpg");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
  } finally {
    upstream.mockRestore();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("视频号只接收预览页明确给出的受信媒体地址", async () => {
  const direct = "https://finder.video.qq.com/clip.mp4";
  const upstream = mockPreview(direct);
  try {
    expect(await resolveMediaMetadata("wechat", url, "", "chrome")).toMatchObject({
      resolverStrategy: "wechat_video",
      audioUrl: direct,
    });
  } finally {
    upstream.mockRestore();
  }
});
