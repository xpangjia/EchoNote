import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Download, FileText, Loader2 } from "lucide-react";
import { TARGET_LANGUAGE_REGISTRY, type MediaItemDetail } from "../../shared/domain";
import { readingModes, type ReadingMode } from "../../shared/reader";
import type { pdfOptions, PdfSelection } from "../../shared/pdf";
import { downloadPdf } from "../lib/api";

function Section({
  title,
  checked,
  onChange,
  unavailable,
  children,
}: {
  title: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  unavailable?: string;
  children?: ReactNode;
}) {
  return (
    <div className="px-3.5 sm:px-4 py-3.5">
      <label className="flex items-center gap-3 cursor-pointer has-disabled:cursor-default">
        <input
          type="checkbox"
          className="size-4 shrink-0 cursor-pointer accent-[var(--accent)] disabled:cursor-default"
          aria-label={title}
          disabled={!!unavailable}
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span className="text-[14px] font-medium">{title}</span>
        {unavailable && (
          <span className="ml-auto text-[12px] text-[var(--text-secondary)]">{unavailable}</span>
        )}
      </label>
      {checked && children && <div className="mt-2 pl-7 space-y-2">{children}</div>}
    </div>
  );
}

const selectStyle =
  "w-full min-w-0 truncate h-9 rounded-lg bg-[var(--bg-surface-subtle)] pl-2.5 cursor-pointer text-[13px]";

export function PdfExportDialog({
  item,
  options,
  onDismiss,
}: {
  item: MediaItemDetail;
  options: ReturnType<typeof pdfOptions>;
  onDismiss: () => void;
}) {
  const { initial, languages, summaries } = options;
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [intro, setIntro] = useState(initial.intro);
  const [summary, setSummary] = useState(!!initial.summaryId);
  const [summaryId, setSummaryId] = useState(initial.summaryId);
  const [transcript, setTranscript] = useState(!!initial.transcript);
  const [mode, setMode] = useState<ReadingMode>(initial.transcript?.mode ?? "source");
  const [lang, setLang] = useState(
    initial.transcript && "lang" in initial.transcript ? initial.transcript.lang : undefined
  );
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const selectedSummary = summaries.find((s) => s.id === summaryId);
  const translation = languages.find((l) => l.lang === lang);
  const missing = item.segments.length - (translation?.count ?? 0);
  const empty = !intro && !transcript && !summary;
  const changed = initial.revision !== item.transcriptRevision;

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => {
      controller.current?.abort();
      node.close();
    };
  }, []);

  async function save() {
    if (pending || empty || changed) return;
    const choice: PdfSelection = {
      revision: initial.revision,
      intro,
      summaryId: summary ? summaryId : null,
      transcript: !transcript ? null : mode === "source" || !lang ? { mode: "source" } : { mode, lang },
    };
    const job = new AbortController();
    controller.current = job;
    setPending(true);
    setError("");
    try {
      await downloadPdf(item.id, choice, job.signal);
      onDismiss();
    } catch (err) {
      if (job.signal.aborted) return;
      setPending(false);
      setError(err instanceof Error ? err.message : "无法生成 PDF，请重试。");
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby={heading}
      onCancel={(e) => {
        e.preventDefault();
        onDismiss();
      }}
      onClick={(e) => {
        if (!pending && e.target === e.currentTarget) onDismiss();
      }}
      className="fixed inset-0 m-auto w-[438px] max-w-[calc(100vw-1.5rem)] max-h-[calc(100dvh-2rem)] rounded-[22px] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-floating)] backdrop:bg-black/35 backdrop:backdrop-blur-[3px]"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        className="p-5 sm:p-6"
      >
        <div className="flex items-center gap-3">
          <span className="shrink-0 grid place-items-center size-11 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
            <FileText size={22} aria-hidden />
          </span>
          <div className="min-w-0">
            <h2 id={heading} className="font-display text-[19px] font-semibold">
              导出 PDF
            </h2>
            <p className="truncate text-[13px] text-[var(--text-secondary)]" title={item.title}>
              {item.title}
            </p>
          </div>
        </div>
        <fieldset
          aria-label="导出内容"
          disabled={pending}
          className="mt-5 min-w-0 rounded-2xl border border-[var(--border-hairline)] divide-y divide-[var(--border-hairline)] text-[13px]"
        >
          <Section
            title="节目简介"
            checked={intro}
            onChange={setIntro}
            unavailable={!options.hasIntro ? "暂无简介" : undefined}
          />
          <Section
            title="AI 总结"
            checked={summary}
            onChange={setSummary}
            unavailable={!summaries.length ? "尚未生成" : undefined}
          >
            {summaries.length > 1 ? (
              <select
                aria-label="总结版本"
                className={selectStyle}
                value={summaryId ?? ""}
                onChange={(e) => setSummaryId(e.target.value)}
              >
                {summaries.map((s) => (
                  <option key={s.id} value={s.id}>
                    v{s.versionNumber} · {s.title}
                  </option>
                ))}
              </select>
            ) : (
              <p className="truncate text-[var(--text-secondary)]">
                v{selectedSummary?.versionNumber} · {selectedSummary?.title}
              </p>
            )}
            {selectedSummary?.stale && (
              <p className="text-[var(--status-warning)]">此版本基于早期文稿，可能遗漏后续内容。</p>
            )}
          </Section>
          <Section
            title="音频文稿"
            checked={transcript}
            onChange={setTranscript}
            unavailable={!initial.transcript ? "暂无文稿" : undefined}
          >
            {translation ? (
              <>
                <div
                  role="group"
                  aria-label="文稿排版"
                  className="grid grid-cols-3 rounded-[10px] bg-[var(--bg-surface-subtle)] p-0.5"
                >
                  {(Object.keys(readingModes) as ReadingMode[]).map((m) => (
                    <button
                      type="button"
                      key={m}
                      className="rounded-lg py-2 font-medium cursor-pointer text-[12px] sm:text-[13px] text-[var(--text-secondary)] aria-pressed:bg-[var(--bg-surface)] aria-pressed:text-[var(--text-primary)] aria-pressed:shadow-sm"
                      aria-pressed={mode === m}
                      onClick={() => setMode(m)}
                    >
                      {readingModes[m]}
                    </button>
                  ))}
                </div>
                {mode !== "source" && (
                  <select
                    aria-label="译文语言"
                    className={selectStyle}
                    value={lang}
                    onChange={(e) => setLang(languages.find((l) => l.lang === e.target.value)?.lang)}
                  >
                    {languages.map((l) => (
                      <option key={l.lang} value={l.lang}>
                        {TARGET_LANGUAGE_REGISTRY[l.lang].label}
                      </option>
                    ))}
                  </select>
                )}
                {mode !== "source" && missing > 0 && (
                  <p className="text-[var(--status-warning)]">还有 {missing} 段未翻译，将保留原文并标记。</p>
                )}
              </>
            ) : (
              <p className="text-[var(--text-secondary)]">暂无译文，将导出原文。</p>
            )}
          </Section>
        </fieldset>
        <p role="status" className="mt-3 text-[13px] text-[var(--text-secondary)]">
          {empty
            ? "请至少选择一项内容。"
            : transcript
              ? "包含全部 " + item.segments.length + " 段及时间戳。"
              : "仅导出所选内容。"}
        </p>
        {(changed || error) && (
          <p role="alert" className="mt-2 text-[13px] text-[var(--status-danger)]">
            {changed ? "文稿已更新，请关闭后重新导出。" : error}
          </p>
        )}
        <div className="mt-5 grid grid-cols-[2fr_3fr] gap-3 text-[14px] font-medium">
          <button
            type="button"
            onClick={onDismiss}
            className="h-11 rounded-xl apple-press bg-[var(--bg-surface-subtle)] cursor-pointer"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={pending || empty || changed}
            className="inline-flex items-center justify-center gap-2 h-11 rounded-xl apple-press bg-[var(--accent)] text-white cursor-pointer disabled:opacity-50 disabled:cursor-default"
          >
            {pending ? (
              <Loader2 size={16} className="animate-spin" aria-hidden />
            ) : (
              <Download size={16} aria-hidden />
            )}
            {pending ? "正在生成…" : "下载 PDF"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
