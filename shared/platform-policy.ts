import type { ItemSource } from "./domain";

export function acceptsLink(source: ItemSource) {
  return source === "xiaoyuzhou" || source === "youtube" || source === "bilibili" || source === "wechat";
}

export const blockedPlatformHint =
  "此版本暂未开放抖音、微博的链接解析。请导入有权使用的音视频或 SRT、VTT 字幕。";
