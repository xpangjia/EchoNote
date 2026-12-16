import type { TranscriptSegment } from "../../shared/domain";

export const maxSubtitleBytes = 2 * 1024 * 1024;

function clock(value: string) {
  const match = /^(?:(\d{1,3}):)?([0-5]\d):([0-5]\d)[,.](\d{3})$/.exec(value);
  if (!match) return NaN;
  return ((Number(match[1] || 0) * 60 + Number(match[2])) * 60 + Number(match[3])) * 1000 + Number(match[4]);
}

export function readSubtitles(buffer: ArrayBuffer): TranscriptSegment[] {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    throw new Error("字幕编码无法识别，请另存为 UTF-8 后导入。");
  }
  if (text.includes("\0")) throw new Error("请提供 UTF-8 文本字幕文件。");
  const segments: TranscriptSegment[] = [];
  for (const block of text
    .replace(/\r\n?/g, "\n")
    .trim()
    .split(/\n(?:[ \t]*\n)+/)) {
    const lines = block.split("\n").map((line) => line.trim());
    if (/^(?:NOTE|STYLE|REGION)(?:\s|$)/.test(lines[0] ?? "")) continue;
    if (/^WEBVTT(?:\s|$)/.test(lines[0] ?? "") && !block.includes("-->")) continue;
    const i = lines[0]?.includes("-->") ? 0 : 1;
    const time = /^(\S+)\s*-->\s*(\S+)(?:\s+.*)?$/.exec(lines[i] ?? "");
    const startMs = clock(time?.[1] ?? "");
    const endMs = clock(time?.[2] ?? "");
    const words = lines.slice(i + 1).join(" ");
    const value = words
      .replace(
        /<\/?(?:b|u|i|c|ruby|rt|font|lang|v)(?:[. \t][^<>]{0,256})?>|<(?:\d{2}:)?\d{2}:\d{2}\.\d{3}>/gi,
        ""
      )
      .replace(/&nbsp;/g, " ")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&")
      .trim();
    if (!value || words.includes("-->") || !(endMs > startMs) || startMs < (segments.at(-1)?.startMs ?? 0)) {
      throw new Error(
        "第 " + (segments.length + 1) + " 段字幕的时间或正文无效，请检查时间顺序和段落间的空行。"
      );
    }
    if (segments.length >= 12000) throw new Error("字幕超过 12,000 段，请分成多个文件。");
    segments.push({ seq: segments.length + 1, startMs, endMs, text: value });
  }
  if (!segments.length) throw new Error("没有找到带时间戳的字幕。");
  return segments;
}
