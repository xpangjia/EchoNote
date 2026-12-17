import type { AppSettings } from "./domain";

export const mediaContainers: Record<string, string> = {
  ".mp3": "mp3",
  ".wav": "wav",
  ".flac": "flac",
  ".aac": "aac",
  ".aiff": "aiff",
  ".m4a": "mov",
  ".mov": "mov",
  ".mp4": "mov",
  ".ogg": "ogg",
  ".opus": "ogg",
  ".webm": "matroska",
  ".mkv": "matroska",
};
export const mediaExtensions = Object.keys(mediaContainers);
export const videoExtensions = [".mp4", ".mov", ".mkv", ".webm"];
export const maxMediaBytes = 512 * 1024 * 1024;
export const maxMediaSeconds = 6 * 60 * 60;
export const mediaLimits =
  "最长 " + maxMediaSeconds / 3600 + " 小时，最大 " + maxMediaBytes / (1024 * 1024) + " MiB";

// Consent is tied to the destination shown before the file leaves this machine.
export function mediaConsent(settings: Pick<AppSettings, "asrProvider" | "asrBaseUrl" | "asrModel">) {
  if (settings.asrProvider === "local_whisper") return "";
  return encodeURIComponent(JSON.stringify([settings.asrProvider, settings.asrBaseUrl, settings.asrModel]));
}
