import type { MediaItemDetail, TargetLanguage } from "./domain";
import { readingRows, type ReadingMode } from "./reader";

export interface PdfSelection {
  revision: number;
  intro: boolean;
  summaryId: string | null;
  transcript: { mode: "source" } | { mode: "translated" | "bilingual"; lang: TargetLanguage } | null;
}

export function introText(html: string | null): string {
  return (html ?? "")
    .replace(/<!--[^]*?-->/g, "")
    .replace(/<(script|style|iframe|object)\b[^>]*>[^]*?<\/\1\s*>/gi, "")
    .replace(/<li\b[^>]*>/gi, "\n• ")
    .replace(/<\/?(?:br|p|h[1-6]|li|div|blockquote|hr)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:nbsp|#160|#x0*a0);/gi, " ")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && line !== "•")
    .join("\n");
}

export function pdfOptions(
  item: MediaItemDetail,
  preferred: { mode?: ReadingMode; lang?: TargetLanguage; summaryId?: string | null } = {}
) {
  const hasIntro = !!introText(item.shownotesHtml);
  const summaries = item.summaries.filter((summary) => summary.content.trim());
  const languages = item.translations.flatMap((record) => {
    const count = readingRows(item.segments, record.entries).filter((row) => row.translation).length;
    return count ? [{ lang: record.targetLang, count }] : [];
  });
  const language = languages.find((entry) => entry.lang === preferred.lang) ?? languages[0];
  const summary = summaries.find((entry) => entry.id === preferred.summaryId) ?? summaries[0];
  const initial: PdfSelection = {
    revision: item.transcriptRevision,
    intro: hasIntro,
    summaryId: summary?.id ?? null,
    transcript: !item.segments.length
      ? null
      : language
        ? { mode: preferred.mode === "bilingual" ? "bilingual" : "translated", lang: language.lang }
        : { mode: "source" },
  };
  return { initial, languages, summaries, hasIntro };
}
