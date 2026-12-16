import { formatTimestamp, type TranscriptSegment, type TranslationEntry } from "./domain";

export const readingModes = { source: "仅原文", bilingual: "双语对照", translated: "仅译文" } as const;
export type ReadingMode = keyof typeof readingModes;
export type ReadingRow = TranscriptSegment & { translation: string | null; model?: string };

export function readingRows(
  segments: TranscriptSegment[],
  translations: TranslationEntry[] = []
): ReadingRow[] {
  const bySeq = new Map(translations.map((entry) => [entry.seq, entry]));
  return segments.map((segment) => {
    const entry = bySeq.get(segment.seq);
    const valid =
      entry &&
      entry.sourceText === segment.text &&
      entry.startMs === segment.startMs &&
      entry.endMs === segment.endMs;
    return {
      ...segment,
      model: valid ? entry.model : undefined,
      translation: valid ? entry.translatedText.trim() || null : null,
    };
  });
}

function time(ms: number, separator: string) {
  const s = Math.floor(ms / 1000);
  return (
    [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((n) => String(n).padStart(2, "0")).join(":") +
    separator +
    String(ms % 1000).padStart(3, "0")
  );
}

export function pastedTranscriptVtt(input: string) {
  const rows: ReadingRow[] = [];
  for (const line of input.split(/\r\n?|\n/)) {
    const text = line.trim();
    if (!text) continue;
    const prior = rows.at(-1);
    const clock = /^\[?(?:(\d{1,3}):)?(\d{1,2}):(\d{2})\]?(?:\s+|$)/.exec(text);
    if (!clock) {
      if (!prior || /^\[?\d+:/.test(text)) throw new Error("请从时间戳开始粘贴，例如 0:00 或 1:02:03。");
      prior.text = (prior.text + " " + text).trim();
      continue;
    }
    const minutes = Number(clock[2]);
    const seconds = Number(clock[3]);
    if (minutes >= 60 || seconds >= 60) throw new Error("请检查时间戳中的分和秒。");
    const startMs = ((Number(clock[1] ?? 0) * 60 + minutes) * 60 + seconds) * 1000;
    if (prior) {
      if (!prior.text) throw new Error("每个时间戳后都需要正文。");
      if (startMs <= prior.startMs) throw new Error("请按先后顺序排列时间戳，同一秒的文字放在一起。");
      prior.endMs = startMs;
    }
    rows.push({
      seq: rows.length + 1,
      startMs,
      endMs: startMs + 3000,
      text: text.slice(clock[0].length).trim(),
      translation: null,
    });
  }
  if (!rows.at(-1)?.text) throw new Error("请粘贴包含时间戳和正文的文稿。");
  return renderRows(rows, "source", "vtt");
}

export function renderRows(rows: ReadingRow[], mode: ReadingMode, format: "text" | "md" | "vtt" | "srt") {
  const prefix = format === "vtt" ? "WEBVTT\n\n" : "";
  return (
    prefix +
    rows
      .map((row, i) => {
        const lines: string[] = [];
        if (mode !== "translated") lines.push(row.text);
        if (mode !== "source") lines.push(row.translation ?? "〔待翻译〕");
        if (format === "text") return "[" + formatTimestamp(row.startMs) + "] " + lines.join("\n");
        if (format === "md")
          return (
            "**" +
            formatTimestamp(row.startMs) +
            "**  \n" +
            lines.map((line) => line.replace(/[\\`*_{}\[\]<>()#!|~]/g, "\\$&")).join("  \n")
          );
        const sep = format === "srt" ? "," : ".";
        const timing = time(row.startMs, sep) + " --> " + time(row.endMs, sep);
        const content = lines
          .map((line) =>
            line
              .replace(/\s*\r?\n\s*/g, " ")
              .replace(/&/g, "&amp;")
              .replace(/</g, "&lt;")
              .replace(/>/g, "&gt;")
          )
          .join("\n");
        return (format === "srt" ? i + 1 + "\n" : "") + timing + "\n" + content;
      })
      .join("\n\n") +
    "\n"
  );
}
