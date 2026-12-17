import { isUserMedia, type MediaItemDetail } from "./domain";

export type DownloadKind = "audio" | "video";

export function downloadSource(item: MediaItemDetail, kind: DownloadKind) {
  if (kind === "audio" && item.localAudioPath) return "audio-copy";
  if (kind === "video" && item.localVideoBytes) return "video-copy";
  if (item.platform === "local" || isUserMedia(item)) return null;

  switch (item.platform) {
    case "youtube":
    case "bilibili":
      return item.sourceUrl ? "platform" : null;
    case "xiaoyuzhou":
      return kind === "audio" && (item.audioUrl || item.sourceUrl) ? "episode" : null;
    case "wechat":
      return item.resolverStrategy === "wechat_video" && item.audioUrl ? "direct" : null;
    case "weibo":
    case "douyin":
      return item.audioUrl ? "direct" : null;
    default:
      return null;
  }
}
