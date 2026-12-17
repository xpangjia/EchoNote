import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Copy,
  Search,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Download,
  LocateFixed,
  FileText,
} from "lucide-react";
import {
  ACTIVE_STAGES,
  formatTimestamp,
  TARGET_LANGUAGES,
  TARGET_LANGUAGE_REGISTRY,
  type MediaItemDetail,
  type TargetLanguage,
  type TranslationVersionInfo,
} from "../../shared/domain";
import { readingModes, readingRows, renderRows, type ReadingMode } from "../../shared/reader";
import { fetchTranslationVersion } from "../lib/api";
import { needsSetup, type EngineGuidance } from "./EngineHint";

interface TranscriptPaneProps extends Pick<EngineGuidance, "translator" | "openSettings"> {
  item: MediaItemDetail;
  currentAudioSec: number;
  onSeekToSec: (sec: number) => void;
  onContinueFull: () => Promise<void>;
  onGenerateTranslation: (lang: TargetLanguage, regenerate?: boolean) => Promise<void>;
  onCancelTranslation: (lang: TargetLanguage) => Promise<void>;
  onExportPdf: (mode: ReadingMode, lang: TargetLanguage) => void;
  onToast: (msg: string) => void;
}

const pageSize = 80;
const chip =
  "whitespace-nowrap py-1.5 rounded-lg text-[13px] font-medium bg-[var(--bg-surface-subtle)] cursor-pointer disabled:opacity-45 disabled:cursor-default";
const arrow =
  "grid place-items-center rounded-lg size-8 bg-[var(--bg-surface-subtle)] cursor-pointer disabled:opacity-35 disabled:cursor-default";
const link = "py-1 text-[13px] text-[var(--accent)] cursor-pointer hover:underline disabled:opacity-45";
const dim = "text-[13px] text-[var(--text-secondary)]";

export function TranscriptPane({
  item,
  currentAudioSec,
  onSeekToSec,
  onContinueFull,
  onToast,
  translator,
  openSettings,
  onGenerateTranslation,
  onCancelTranslation,
  onExportPdf,
}: TranscriptPaneProps) {
  const [mode, setMode] = useState<ReadingMode>("source");
  const [language, setLanguage] = useState<TargetLanguage>();
  const lang = language ?? item.translations[0]?.targetLang ?? (item.sourceLanguage === "zh" ? "en" : "zh");
  const record = item.translations.find((t) => t.targetLang === lang);
  const rows = useMemo(() => readingRows(item.segments, record?.entries), [item.segments, record?.entries]);
  const [keyword, setKeyword] = useState("");
  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return q
      ? rows.filter((row) => row.text.toLowerCase().includes(q) || row.translation?.toLowerCase().includes(q))
      : rows;
  }, [keyword, rows]);
  const [pageIndex, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const page = Math.min(pageIndex, pages - 1);
  const [busy, setBusy] = useState(false);
  const [snapshot, setSnapshot] = useState<{ info: TranslationVersionInfo; text: string }>();
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const tools = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ seq: string; y?: number } | null>(null);
  const running = record?.status === "running";
  const missing = rows.filter((row) => !row.translation).length;
  const polish = lang === "zh-polish";
  const ready = !ACTIVE_STAGES.has(item.stage);
  const lastSec = item.transcribedSec ?? Math.round((rows.at(-1)?.endMs ?? 0) / 1000);
  const partial =
    item.stage === "ready" &&
    item.hasAudio &&
    item.localAudioPath &&
    item.durationSec &&
    item.durationSec - lastSec > (item.transcribedSec != null ? 1 : 90);

  function rememberPosition() {
    const top = tools.current?.getBoundingClientRect().bottom ?? 0;
    const row = Array.from(list.current?.children ?? []).find(
      (el) => el.getBoundingClientRect().bottom > top
    );
    if (row && row.getBoundingClientRect().top < window.innerHeight)
      anchor.current = { seq: row.getAttribute("data-seq")!, y: row.getBoundingClientRect().top };
  }

  useLayoutEffect(() => {
    if (!anchor.current) return;
    const { seq, y } = anchor.current;
    const el = list.current?.querySelector('[data-seq="' + seq + '"]');
    if (el && y === undefined) el.scrollIntoView({ block: "center" });
    else if (el && y !== undefined) {
      const scroller = el.closest(".overflow-y-auto");
      if (scroller && scroller.scrollTop > 0) scroller.scrollTop += el.getBoundingClientRect().top - y;
    }
    anchor.current = null;
  });

  function navigate(index: number) {
    const row = filtered[index];
    if (!row) return;
    anchor.current = { seq: String(row.seq) };
    setPage(Math.floor(index / pageSize));
    if (Math.floor(index / pageSize) === page) {
      list.current?.querySelector('[data-seq="' + row.seq + '"]')?.scrollIntoView({ block: "center" });
      anchor.current = null;
    }
  }

  async function translate(force = false) {
    if (!running && needsSetup(translator)) return openSettings("translation");
    if (!running && translator.remote && !window.confirm(translator.hint + " 确认发送文稿并开始处理吗？"))
      return;
    setBusy(true);
    try {
      if (running) await onCancelTranslation(lang);
      else await onGenerateTranslation(lang, force);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }

  async function viewHistory(info: TranslationVersionInfo) {
    try {
      const { version } = await fetchTranslationVersion(item.id, lang, info.id);
      const past = version.entries.map((entry) => ({
        ...entry,
        text: entry.sourceText,
        translation: entry.translatedText,
      }));
      setSnapshot({ info, text: renderRows(past, "bilingual", "text") });
      dialog.current?.showModal();
    } catch {
      onToast("读取历史版本失败，请刷新笔记。");
    }
  }

  if (!rows.length)
    return (
      <div className="apple-card rounded-2xl p-8 text-center text-sm">
        {ready ? "尚未取得文稿。" : "取得字幕或完成转写后，文稿会显示在这里。"}
      </div>
    );

  const action = running
    ? "取消翻译"
    : polish
      ? missing
        ? "生成精校稿"
        : "重新精校"
      : !missing
        ? "重新翻译"
        : missing < rows.length
          ? "补译 " + missing + " 段"
          : "生成译文";
  return (
    <section className="space-y-3">
      {partial && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          已转写至 {formatTimestamp(lastSec * 1000)} / {formatTimestamp(item.durationSec! * 1000)}
          <button className={link} onClick={() => void onContinueFull()}>
            继续转写剩余全集
          </button>
        </div>
      )}
      <div ref={tools} className="sticky top-[64px] z-10 apple-card rounded-2xl p-2.5 sm:px-3 space-y-2.5">
        <div className="grid grid-cols-[1fr_auto] sm:grid-cols-[auto_1fr_auto] gap-2.5 items-center">
          <div
            role="group"
            aria-label="阅读方式"
            className="grid grid-cols-[auto_auto_auto] gap-0.5 rounded-xl bg-[var(--bg-surface-subtle)] p-0.5"
          >
            {(Object.keys(readingModes) as ReadingMode[]).map((m) => (
              <button
                key={m}
                aria-pressed={mode === m}
                onClick={() => {
                  rememberPosition();
                  setMode(m);
                }}
                className={chip + " px-1.5 sm:px-3"}
                style={mode === m ? { color: "white", background: "var(--accent)" } : {}}
              >
                {readingModes[m]}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2 col-span-full sm:col-span-1 row-start-2 sm:row-start-auto px-2.5 h-9 bg-[var(--bg-surface-subtle)] rounded-lg text-[13px] focus-within:ring-2 focus-within:ring-[var(--accent)]">
            <Search size={15} aria-hidden className="text-[var(--text-secondary)] shrink-0" />
            <input
              type="search"
              value={keyword}
              onChange={(e) => {
                setKeyword(e.target.value);
                setPage(0);
              }}
              placeholder="搜索原文或译文"
              aria-label="搜索原文或译文"
              className="w-full min-w-0 bg-transparent focus-visible:outline-none!"
            />
            <span className="whitespace-nowrap tabular-nums text-[12px] text-[var(--text-secondary)]">
              共 {filtered.length} 段
            </span>
          </label>
          <ExportOptions
            itemId={item.id}
            mode={mode}
            lang={lang}
            onPdf={() => onExportPdf(mode, lang)}
            onCopy={async () => {
              try {
                await navigator.clipboard.writeText(renderRows(rows, mode, "text"));
                onToast("已复制全文 · " + readingModes[mode]);
              } catch {
                onToast("剪贴板不可用，请下载全文。");
              }
            }}
          />
        </div>
        {(mode !== "source" || pages > 1 || item.hasAudio) && (
          <div className="flex flex-col sm:flex-row gap-x-3 gap-y-2 items-stretch sm:items-center pt-2 border-t border-[var(--border-hairline)]">
            {mode !== "source" && (
              <div className="flex items-center gap-2.5 sm:gap-3" role="group" aria-label="翻译操作">
                <select
                  className={chip + " pl-2.5 w-24 min-w-0 flex-1 sm:flex-none sm:w-32"}
                  aria-label="翻译或精校"
                  value={lang}
                  onChange={(e) => {
                    rememberPosition();
                    setLanguage(e.target.value as TargetLanguage);
                  }}
                >
                  <optgroup label="翻译为">
                    {TARGET_LANGUAGES.filter((l) => l !== "zh-polish").map((l) => (
                      <option key={l} value={l}>
                        {TARGET_LANGUAGE_REGISTRY[l].shortLabel}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="精校">
                    <option value="zh-polish">
                      {item.sourceLanguage === "zh" ? "中文精校" : "译为中文并精校"}
                    </option>
                  </optgroup>
                </select>
                <button
                  disabled={busy || (!running && !ready)}
                  className={link + " min-h-8 whitespace-nowrap font-medium"}
                  onClick={() => void translate()}
                >
                  {action}
                </button>
                {missing > 0 && missing < rows.length && !running && (
                  <button
                    className="text-[var(--text-secondary)] min-h-8 text-[13px] whitespace-nowrap cursor-pointer hover:underline disabled:opacity-45"
                    disabled={busy || !ready}
                    onClick={() => void translate(true)}
                  >
                    全部重做
                  </button>
                )}
                {running && (
                  <span className={dim + " tabular-nums"}>
                    处理中 {record.completedBatches}/{record.totalBatches} 批
                  </span>
                )}
                {!running && !missing && <span className={dim}>已对齐</span>}
              </div>
            )}
            {(pages > 1 || item.hasAudio) && (
              <nav
                aria-label="文稿导航"
                className="flex items-center justify-between sm:justify-end gap-2 sm:ml-auto whitespace-nowrap"
              >
                {item.hasAudio && (
                  <button
                    className={link + " flex items-center gap-1.5"}
                    aria-label="定位播放"
                    title="定位到当前播放位置"
                    onClick={() => {
                      const i = filtered.findIndex((row) => row.endMs > currentAudioSec * 1000);
                      if (i >= 0) navigate(i);
                      else onToast("当前范围内没有对应的段落");
                    }}
                  >
                    <LocateFixed size={15} aria-hidden />
                    <span className="sm:hidden lg:inline">定位播放</span>
                  </button>
                )}
                {pages > 1 && (
                  <div className="flex items-center gap-1 ml-auto">
                    <button
                      className={arrow}
                      aria-label="上一页"
                      title="上一页"
                      disabled={page === 0}
                      onClick={() => navigate((page - 1) * pageSize)}
                    >
                      <ChevronLeft size={16} />
                    </button>
                    <span className={dim + " text-center tabular-nums min-w-12"} aria-live="polite">
                      {page + 1} / {pages}
                    </span>
                    <button
                      className={arrow}
                      aria-label="下一页"
                      title="下一页"
                      disabled={page + 1 >= pages}
                      onClick={() => navigate((page + 1) * pageSize)}
                    >
                      <ChevronRight size={16} />
                    </button>
                  </div>
                )}
              </nav>
            )}
          </div>
        )}
      </div>
      {mode !== "source" && !!record?.history?.length && (
        <details className={dim + " px-2"}>
          <summary className="cursor-pointer">历史版本 · {record.history.length} 次成功记录</summary>
          {record.history.map((v) => (
            <button key={v.id} className={link + " block text-left"} onClick={() => void viewHistory(v)}>
              {new Date(v.createdAt).toLocaleString()} · {v.model} · {v.segmentCount} 段 ·{" "}
              {v.id === record.publishedVersionId ? "当前版本" : "查看当时原文与译文"}
            </button>
          ))}
        </details>
      )}
      <dialog
        ref={dialog}
        className="m-auto w-[min(700px,90vw)] max-h-[75vh] p-5 rounded-2xl bg-[var(--bg-surface)] text-[var(--text-primary)] backdrop:bg-black/35"
      >
        <div className="flex justify-between gap-3 items-center mb-3">
          <strong>只读快照 · {snapshot?.info.model}</strong>
          {snapshot && (
            <a
              className={link}
              download="文稿历史版本.txt"
              href={"data:text/plain;charset=utf-8," + encodeURIComponent(snapshot.text)}
            >
              保存快照
            </a>
          )}
          <button className={chip + " px-2.5"} onClick={() => dialog.current?.close()}>
            关闭
          </button>
        </div>
        <pre className="whitespace-pre-wrap break-words font-sans text-sm">{snapshot?.text}</pre>
      </dialog>
      <div ref={list} className="apple-card rounded-[20px] divide-y">
        {filtered.slice(page * pageSize, (page + 1) * pageSize).map((row) => {
          const playing =
            currentAudioSec > 0 &&
            currentAudioSec * 1000 >= row.startMs &&
            currentAudioSec * 1000 < row.endMs;
          return (
            <div
              key={row.seq}
              data-seq={row.seq}
              className="px-3 sm:px-6 py-4 flex items-start gap-3 sm:gap-5"
              style={{
                borderColor: "var(--border-hairline)",
                background: playing ? "var(--accent-soft)" : undefined,
              }}
            >
              <button
                disabled={!item.hasAudio}
                className="mt-0.5 rounded-md px-1.5 py-1 bg-[var(--bg-surface-subtle)] text-[12px] font-mono-num cursor-pointer disabled:cursor-default"
                onClick={() => onSeekToSec(row.startMs / 1000)}
              >
                {formatTimestamp(row.startMs)}
              </button>
              <div className="flex-1 min-w-0 [overflow-wrap:anywhere] text-[15px] leading-[1.75] space-y-1">
                {mode !== "translated" && <p>{row.text}</p>}
                {mode !== "source" && (
                  <p
                    title={row.model}
                    style={{
                      color: !row.translation
                        ? "var(--text-secondary)"
                        : mode === "bilingual"
                          ? "var(--accent)"
                          : undefined,
                    }}
                  >
                    {row.translation || (polish ? "待精校" : "待翻译")}
                  </p>
                )}
              </div>
            </div>
          );
        })}
        {!filtered.length && <p className="px-5 py-8 text-center text-sm">没有找到包含该关键词的段落。</p>}
      </div>
    </section>
  );
}

function ExportOptions({
  itemId,
  mode,
  lang,
  onCopy,
  onPdf,
}: {
  itemId: string;
  mode: ReadingMode;
  lang: TargetLanguage;
  onCopy: () => Promise<void>;
  onPdf: () => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  const action =
    "flex items-center gap-3 px-3 py-2.5 cursor-pointer rounded-lg hover:bg-[var(--bg-surface-subtle)] text-[13.5px] w-full";
  function close() {
    setOpen(false);
    toggle.current?.focus({ preventScroll: true });
  }
  return (
    <div
      className="relative"
      ref={root}
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.preventDefault();
          close();
        }
      }}
    >
      <button
        type="button"
        aria-label="导出全文"
        aria-expanded={open}
        title="复制或导出全文"
        ref={toggle}
        className="flex h-9 cursor-pointer items-center gap-1.5 px-2 sm:px-3 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] text-[13px] font-medium whitespace-nowrap"
        onClick={() => setOpen(!open)}
      >
        <Download size={15} aria-hidden />
        导出
        <ChevronDown size={13} aria-hidden className="hidden sm:block" />
      </button>
      {open && (
        <div
          role="group"
          aria-label="导出选项"
          className="absolute right-0 top-full mt-2 p-1.5 w-[198px] max-h-[50dvh] overflow-y-auto rounded-xl shadow-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]"
        >
          <button
            type="button"
            aria-haspopup="dialog"
            className={action + " text-[var(--accent)] font-medium"}
            onClick={() => {
              close();
              onPdf();
            }}
          >
            <Download size={15} aria-hidden />
            导出 PDF
          </button>
          <div className="my-1 border-t border-[var(--border-hairline)]" />
          <p className="text-xs px-3 pt-2 pb-1 text-[var(--text-secondary)]">
            {readingModes[mode]} · 全部段落
          </p>
          <button
            className={action}
            onClick={() => {
              close();
              void onCopy();
            }}
          >
            <Copy size={15} aria-hidden />
            复制全文
          </button>
          <div className="my-1 border-t border-[var(--border-hairline)]" />
          {(["md", "srt", "vtt"] as const).map((format) => (
            <a
              key={format}
              download
              className={action}
              onClick={close}
              title={"导出" + readingModes[mode] + " ." + format}
              href={`/api/items/${itemId}/export?type=transcript&mode=${mode}&lang=${lang}&format=${format}`}
            >
              <FileText size={15} aria-hidden />
              {format === "md" ? "Markdown" : format.toUpperCase()}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}
