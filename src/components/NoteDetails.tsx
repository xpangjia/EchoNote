import { useRef, useState } from "react";
import { ListChecks, SlidersHorizontal, X } from "lucide-react";
import { ACTIVE_STAGES, TARGET_LANGUAGE_REGISTRY, type MediaItemDetail } from "../../shared/domain";
import { EngineHint, type EngineGuidance } from "./EngineHint";
import { ResolverBadge } from "./PlatformBadge";

interface NoteDetailsProps extends EngineGuidance {
  item: MediaItemDetail;
  summaryError: string | null;
}

const panels = { 任务详情: ListChecks, 模型设置: SlidersHorizontal };
type Panel = keyof typeof panels;

export function NoteDetails({
  item,
  summaryError,
  voice,
  writer,
  translator,
  openSettings,
}: NoteDetailsProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [panel, setPanel] = useState<Panel>("任务详情");
  const optional =
    item.stage === "ready" && item.progressMessage.startsWith("文稿已保存，") ? item.progressMessage : "";
  const summaryIssue = summaryError ?? optional.match(/总结失败（[^）]+）/)?.[0];
  const translationIssue = !item.translations.length && optional.match(/翻译失败（[^）]+）/)?.[0];
  const stopped = item.stage === "failed" || item.stage === "cancelled";
  const attention =
    stopped || summaryIssue || translationIssue || item.translations.some((t) => t.status === "failed");
  const configure: EngineGuidance["openSettings"] = (task) => {
    dialog.current?.close();
    openSettings(task);
  };
  return (
    <>
      <div className="flex items-center gap-1 sm:gap-2">
        {(Object.keys(panels) as Panel[]).map((name) => {
          const Icon = panels[name];
          const marked = name === "任务详情" && !!attention;
          return (
            <button
              key={name}
              type="button"
              aria-haspopup="dialog"
              aria-label={name}
              aria-description={marked ? "有未完成任务" : undefined}
              title={marked ? "任务详情 · 有未完成任务" : name}
              className="apple-press cursor-pointer flex h-9 min-w-8 items-center justify-center gap-1.5 rounded-lg px-1 sm:px-2.5 text-[13px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-subtle)] hover:text-[var(--text-primary)]"
              onClick={() => {
                setPanel(name);
                dialog.current?.showModal();
              }}
            >
              <span className="relative">
                <Icon size={16} aria-hidden />
                {marked && (
                  <span className="absolute -top-1 -right-1 h-2 w-2 rounded-full bg-[var(--status-warning)] ring-2 ring-[var(--bg-surface)]" />
                )}
              </span>
              <span className="whitespace-nowrap">
                {name.slice(0, 2)}
                <span className="hidden min-[410px]:inline">{name.slice(2)}</span>
              </span>
            </button>
          );
        })}
      </div>
      <dialog
        className="m-auto w-[min(480px,92vw)] max-h-[80dvh] overflow-y-auto rounded-[20px] shadow-2xl bg-[var(--bg-surface)] text-[var(--text-primary)] backdrop:bg-black/35"
        ref={dialog}
        aria-labelledby="note-panel-title"
      >
        <div className="sticky top-0 flex items-center justify-between gap-3 bg-[var(--bg-surface)] pl-5 pr-3 py-3 border-b border-[var(--border-hairline)]">
          <h2 id="note-panel-title" className="font-semibold">
            {panel}
          </h2>
          <button
            type="button"
            className="apple-press cursor-pointer rounded-full p-2 text-[var(--text-secondary)] bg-[var(--bg-surface-subtle)]"
            aria-label={"关闭" + panel}
            onClick={() => dialog.current?.close()}
          >
            <X size={16} />
          </button>
        </div>
        <div className="px-5 py-1 divide-y divide-[var(--border-hairline)] text-[13.5px] leading-relaxed [overflow-wrap:anywhere] [&>section]:py-4 [&_h3]:mb-1.5 [&_h3]:font-semibold">
          {panel === "任务详情" ? (
            <>
              <section>
                <h3>文稿</h3>
                <div className="flex flex-wrap items-center gap-2 text-[var(--text-secondary)]">
                  {item.segmentCount > 0 && (
                    <span>
                      {item.segmentCount} 段 · 原文修订 {item.transcriptRevision}
                    </span>
                  )}
                  <ResolverBadge strategy={item.resolverStrategy} />
                </div>
                {stopped ? (
                  <p className="text-[var(--status-warning)]">
                    {item.errorMessage || item.progressMessage || "处理未完成"}
                  </p>
                ) : (
                  ACTIVE_STAGES.has(item.stage) && <p>{item.progressMessage}</p>
                )}
              </section>
              {(summaryIssue || item.summaries.length > 0) && (
                <section>
                  <h3>AI 总结</h3>
                  {summaryIssue && <p className="text-[var(--status-warning)]">{summaryIssue}</p>}
                  {item.summaries.length > 0 && <p>已保存 {item.summaries.length} 份总结</p>}
                </section>
              )}
              {translationIssue && (
                <section>
                  <h3>翻译</h3>
                  <p className="text-[var(--status-warning)]">{translationIssue}</p>
                </section>
              )}
              {item.translations.map((t) => (
                <section key={t.id}>
                  <h3>{TARGET_LANGUAGE_REGISTRY[t.targetLang].label}</h3>
                  {t.status === "failed" && (
                    <p className="text-[var(--status-warning)]">{t.errorMessage || "本次处理未完成。"}</p>
                  )}
                  <p>
                    {t.status === "running"
                      ? `处理中 · ${t.completedBatches} / ${t.totalBatches} 批`
                      : t.status === "failed" && t.publishedVersionId
                        ? "已保留上次成功版本。"
                        : `已保存 ${t.entries.length} 段`}
                  </p>
                </section>
              ))}
              {item.importFailures.length > 0 && (
                <section>
                  <h3>导入失败记录 · 最近 {item.importFailures.length} 次</h3>
                  <ol className="space-y-3 text-[var(--text-secondary)]">
                    {item.importFailures.map((entry, i) => (
                      <li key={i}>
                        <p>
                          {new Date(entry.recordedAt).toLocaleString()} · {entry.step}
                        </p>
                        <p>
                          <code>{entry.code}</code> · Bun {entry.runtime}
                          {entry.tools && " · " + entry.tools}
                        </p>
                      </li>
                    ))}
                  </ol>
                </section>
              )}
            </>
          ) : (
            <>
              {(
                [
                  ["asr", "语音转写", voice],
                  ["llm", "AI 总结", writer],
                  ["translation", "翻译与精校", translator],
                ] as const
              ).map(([task, name, status]) => (
                <section key={task}>
                  <h3>{name}</h3>
                  <EngineHint task={task} status={status} openSettings={configure} />
                </section>
              ))}
              {!!item.translations.length && (
                <section>
                  <h3>最近使用的翻译模型</h3>
                  {item.translations.map((t) => (
                    <p key={t.id}>
                      {TARGET_LANGUAGE_REGISTRY[t.targetLang].shortLabel} · {t.model}
                    </p>
                  ))}
                </section>
              )}
              {!!item.summaries.length && (
                <section>
                  <h3>总结使用的模型</h3>
                  {item.summaries.map((s) => (
                    <p key={s.id}>
                      v{s.versionNumber} · {s.model}
                    </p>
                  ))}
                </section>
              )}
            </>
          )}
        </div>
      </dialog>
    </>
  );
}
