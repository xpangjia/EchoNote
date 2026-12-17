import { renameSync, rmSync } from "node:fs";
import type { ItemSource } from "../../shared/domain";

export const wechatMediaHosts = ["finder.video.qq.com", "findermp.video.qq.com"];

const hosts: Record<ItemSource, string[]> = {
  wechat: wechatMediaHosts,
  local: [],
  local_media: [],
  youtube: ["googlevideo.com"],
  bilibili: ["bilivideo.com", "bilivideo.cn", "hdslb.com"],
  xiaoyuzhou: ["xyzcdn.net", "xiaoyuzhoufm.com"],
  douyin: ["douyinvod.com", "douyin.com", "bytecdn.cn"],
  weibo: ["weibocdn.com", "weibo.com", "sinaimg.cn", "weibocdn.cn"],
};

export function trustedAddress(url: URL, suffixes: string[]) {
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.port &&
    suffixes.some((domain) => url.hostname === domain || url.hostname.endsWith("." + domain))
  );
}

export async function fetchMedia(platform: ItemSource, source: string, options: RequestInit = {}) {
  const url = new URL(source);
  if (!trustedAddress(url, hosts[platform])) throw new Error("媒体地址不在平台允许范围内，请改用本地文件。");
  const timeout = AbortSignal.timeout(15 * 60_000);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  return fetch(url, { ...options, redirect: "error", signal });
}

export function validMediaType(res: Response) {
  return /^(?:audio\/[\w.+-]+|video\/[\w.+-]+|application\/octet-stream)(?:;|$)/i.test(
    res.headers.get("content-type") ?? ""
  );
}

export async function storeMedia(res: Response, target: string, limit = 512 * 1024 * 1024) {
  if (!res.body || !validMediaType(res) || Number(res.headers.get("content-length")) > limit) {
    await res.body?.cancel();
    throw new Error("媒体类型不支持或文件超过大小限制。");
  }
  const temp = target + "." + crypto.randomUUID() + ".part";
  const sink = Bun.file(temp).writer();
  const reader = res.body.getReader();
  let closed = false;
  let bytes = 0;
  try {
    while (true) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      bytes += chunk.byteLength;
      if (bytes > limit) throw new Error("媒体超过大小限制。");
      sink.write(chunk);
      await sink.flush();
    }
    await sink.end();
    closed = true;
    if (!bytes) throw new Error("媒体内容为空。");
    renameSync(temp, target);
  } finally {
    await reader.cancel().catch(() => {});
    try {
      if (!closed) await sink.end();
    } finally {
      rmSync(temp, { force: true });
    }
  }
}
