import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { decodeString } from "micromark-util-decode-string";
import {
  formatDurationSec,
  formatTimestamp,
  PLATFORM_REGISTRY,
  SUMMARY_PRESET_REGISTRY,
  TARGET_LANGUAGE_REGISTRY,
  type MediaItemDetail,
} from "../../shared/domain";
import { introText, type PdfSelection } from "../../shared/pdf";
import { readingModes, readingRows } from "../../shared/reader";
import { pdfStyle, runningTitle } from "./pdf-style";

function Masthead({ item }: { item: MediaItemDetail }) {
  const heights = [
    5, 9, 14, 7, 10, 18, 22, 14, 6, 8, 15, 8, 6, 4, 7, 12, 19, 28, 22, 10, 16, 24, 16, 11, 5, 8, 12, 8, 6, 11,
    6, 4,
  ];
  return (
    <header>
      <div className="brand">
        <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden>
          <rect width="26" height="26" fill="#0969d5" rx="7" />
          <path
            d="M5 14h1.5V9a1.6 1.6 0 0 1 3.2 0v10a1.6 1.6 0 0 0 3.2 0V7a1.6 1.6 0 0 1 3.2 0v9a1.6 1.6 0 0 0 3.2 0v-4H21"
            fill="none"
            stroke="white"
            strokeWidth="1.65"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        EchoNote
        <svg width="132" height="30" viewBox="0 0 132 30" aria-hidden>
          {heights.map((h, i) => (
            <rect
              key={i}
              x={i * 4 + 3}
              y={15 - h / 2}
              width="2"
              height={h}
              rx="1"
              fill="#1672d6"
              opacity={0.26 + h / 42}
            />
          ))}
        </svg>
      </div>
      <h1>{item.title}</h1>
      <div className="meta">
        <span>{PLATFORM_REGISTRY[item.platform].label}</span>
        {item.author.trim() && <span>{item.author}</span>}
        {!!item.durationSec && <span>{formatDurationSec(item.durationSec)}</span>}
      </div>
    </header>
  );
}

function Transcript({
  item,
  choice,
}: {
  item: MediaItemDetail;
  choice: NonNullable<PdfSelection["transcript"]>;
}) {
  const track =
    choice.mode === "source" ? undefined : item.translations.find((t) => t.targetLang === choice.lang);
  const rows = readingRows(item.segments, track?.entries);
  return (
    <>
      {rows.map((row) => (
        <div className="cue" key={row.seq}>
          <time>{formatTimestamp(row.startMs)}</time>
          {choice.mode === "source" ? (
            <p>{row.text}</p>
          ) : row.translation ? (
            <>
              {choice.mode === "bilingual" && <p className="original">{row.text}</p>}
              <p>{row.translation}</p>
            </>
          ) : (
            <p>
              <span className="missing">{choice.lang === "zh-polish" ? "待精校" : "待翻译"}</span>
              {row.text}
            </p>
          )}
        </div>
      ))}
    </>
  );
}

export function pdfHtml(item: MediaItemDetail, selection: PdfSelection): string {
  const { intro, summaryId, transcript } = selection;
  const summary = item.summaries.find((s) => s.id === summaryId);
  const sections: { title: string; detail?: string; body: ReactNode }[] = [];
  if (intro)
    sections.push({
      title: "节目简介",
      body: (
        <div className="intro">
          {introText(item.shownotesHtml)
            .split("\n")
            .map((line, i) => (
              <p key={i}>{decodeString(line.replaceAll("\\", "\\\\"))}</p>
            ))}
        </div>
      ),
    });
  if (summary)
    sections.push({
      title: "AI 总结",
      detail: SUMMARY_PRESET_REGISTRY[summary.preset].label + " · 第 " + summary.versionNumber + " 版",
      body: (
        <div className="prose">
          {summary.stale && <p className="note">此版本基于早期文稿，内容可能与当前文稿有出入。</p>}
          <ReactMarkdown
            skipHtml
            remarkPlugins={[remarkGfm]}
            disallowedElements={["img"]}
            components={{
              a: ({ children }) => <>{children}</>,
              input: ({ checked }) => <span>{checked ? "[x] " : "[ ] "}</span>,
            }}
          >
            {summary.content}
          </ReactMarkdown>
        </div>
      ),
    });
  if (transcript) {
    const language = transcript.mode === "source" ? "" : TARGET_LANGUAGE_REGISTRY[transcript.lang].shortLabel;
    sections.push({
      title: "音频文稿",
      detail: [language, readingModes[transcript.mode], item.segments.length + " 段"]
        .filter(Boolean)
        .join(" · "),
      body: <Transcript item={item} choice={transcript} />,
    });
  }
  return (
    "<!doctype html>" +
    renderToStaticMarkup(
      <html lang="zh-CN">
        <head>
          <meta charSet="utf-8" />
          <meta
            httpEquiv="Content-Security-Policy"
            content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'"
          />
          <title>{item.title}</title>
          <style>{pdfStyle + runningTitle(item.title)}</style>
        </head>
        <body>
          <Masthead item={item} />
          <main>
            {sections.map(({ title, detail, body }, i) => (
              <section key={title}>
                <div className="section-title">
                  <span className="index">{String(i + 1).padStart(2, "0")}</span>
                  <h2>{title}</h2>
                  {detail && <span className="detail">{detail}</span>}
                </div>
                {body}
              </section>
            ))}
          </main>
        </body>
      </html>
    )
  );
}
