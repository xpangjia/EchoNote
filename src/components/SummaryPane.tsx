import { useMemo, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { DeleteDialog } from "./DeleteDialog";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy, Download, Loader2, RefreshCw, SlidersHorizontal, Sparkles, Trash2 } from "lucide-react";
import {
  SUMMARY_PRESET_REGISTRY,
  type MediaItemDetail,
  type SummaryPresetId,
  type SummaryVersion,
} from "../../shared/domain";

interface SummaryPaneProps {
  onConfigure?: () => void;
  item: MediaItemDetail;
  onRegenerate: (preset: SummaryPresetId, instruction: string) => Promise<void | false>;
  onDeleteVersion: (summaryId: string) => Promise<void>;
  renderPdfButton: (summaryId?: string) => ReactNode;
  onSeekToSec: (sec: number) => void;
  onToast: (msg: string) => void;
}

const PRESET_CHIPS: SummaryPresetId[] = [
  "deep-notes",
  "action-list",
  "tech-breakdown",
  "quick-brief",
  "knowledge-card",
];

function parseStampToSec(stamp: string): number {
  const parts = stamp.split(":").map((n) => Number(n));
  if (parts.length === 3) {
    return (parts[0] ?? 0) * 3600 + (parts[1] ?? 0) * 60 + (parts[2] ?? 0);
  }
  return (parts[0] ?? 0) * 60 + (parts[1] ?? 0);
}

function renderWithTimestamps(children: ReactNode, onSeekToSec: (sec: number) => void): ReactNode {
  if (typeof children === "string") {
    const regex = /\[(\d{1,2}:\d{2}(?::\d{2})?)\]|\b(\d{1,2}:\d{2}(?::\d{2})?)\b/g;
    const parts: ReactNode[] = [];
    let lastIdx = 0;
    let match: RegExpExecArray | null;
    let keyIdx = 0;

    while ((match = regex.exec(children)) !== null) {
      if (match.index > lastIdx) {
        parts.push(children.slice(lastIdx, match.index));
      }
      const stamp = match[1] ?? match[2] ?? "00:00";
      const sec = parseStampToSec(stamp);
      parts.push(
        <button
          key={`ts-${keyIdx++}`}
          type="button"
          onClick={() => onSeekToSec(sec)}
          title={`跳转到 ${stamp} 播放`}
          className="inline-flex items-center px-1.5 py-0.5 mx-0.5 rounded-md text-[12px] font-mono-num font-medium apple-press cursor-pointer align-baseline"
          style={{
            backgroundColor: "var(--accent-soft)",
            color: "var(--accent)",
          }}
        >
          {stamp}
        </button>
      );
      lastIdx = regex.lastIndex;
    }

    if (lastIdx === 0) return children;
    if (lastIdx < children.length) parts.push(children.slice(lastIdx));
    return parts;
  }

  if (Array.isArray(children)) {
    return children.map((child, idx) => <span key={idx}>{renderWithTimestamps(child, onSeekToSec)}</span>);
  }

  return children;
}

export function SummaryPane({
  onConfigure,
  item,
  onRegenerate,
  onDeleteVersion,
  renderPdfButton,
  onSeekToSec,
  onToast,
}: SummaryPaneProps) {
  const [deleting, setDeleting] = useState<SummaryVersion | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [selectedPreset, setSelectedPreset] = useState<SummaryPresetId>("deep-notes");
  const [customInstruction, setCustomInstruction] = useState("");
  const [generating, setGenerating] = useState(false);
  const [copied, setCopied] = useState(false);

  const activeSummary: SummaryVersion | null = useMemo(() => {
    if (item.summaries.length === 0) return null;
    if (selectedId) {
      const hit = item.summaries.find((s) => s.id === selectedId);
      if (hit) return hit;
    }
    return item.summaries[0] ?? null;
  }, [item.summaries, selectedId]);

  const hasTranscript = item.segments.length > 0;
  const nextVersion = (item.summaries[0]?.versionNumber ?? 0) + 1;

  async function handleGenerate(e: React.FormEvent) {
    e.preventDefault();
    if (!hasTranscript || generating) return;
    if (onConfigure) return onConfigure();
    setGenerating(true);
    try {
      if ((await onRegenerate(selectedPreset, customInstruction.trim())) === false) return;
      setSelectedId(null);
      setCustomInstruction("");
      setComposerOpen(false);
    } finally {
      setGenerating(false);
    }
  }

  async function handleCopy() {
    if (!activeSummary) return;
    await navigator.clipboard.writeText(activeSummary.content);
    setCopied(true);
    onToast("已复制当前 AI 总结 Markdown");
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div className="space-y-5">
      {deleting && (
        <DeleteDialog
          heading="删除这个总结版本？"
          title={`v${deleting.versionNumber} · ${deleting.title}`}
          description="此版本删除后无法恢复。原文、译文和其他总结版本会保留。"
          onDismiss={() => setDeleting(null)}
          onDelete={() => onDeleteVersion(deleting.id)}
        />
      )}
      <div className="apple-card rounded-[18px] p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-1.5 flex-wrap">
            {item.summaries.length > 0 ? (
              item.summaries.map((ver) => {
                const isActive = ver.id === activeSummary?.id;
                return (
                  <button
                    key={ver.id}
                    type="button"
                    onClick={() => setSelectedId(ver.id)}
                    className="relative px-3 py-1.5 rounded-full text-[13px] font-medium apple-press cursor-pointer transition-colors"
                    style={{
                      color: isActive ? "var(--text-primary)" : "var(--text-secondary)",
                    }}
                  >
                    {isActive ? (
                      <motion.span
                        layoutId="active-summary-version"
                        transition={{ type: "spring", bounce: 0, duration: 0.34 }}
                        className="absolute inset-0 rounded-full"
                        style={{
                          backgroundColor: "var(--bg-surface-subtle)",
                          boxShadow: "0 1px 2px rgba(0,0,0,0.06)",
                        }}
                      />
                    ) : null}
                    <span className="relative z-10 inline-flex items-center gap-1.5">
                      <span className="font-mono-num text-[11.5px] opacity-70">v{ver.versionNumber}</span>
                      <span>{ver.title}</span>
                    </span>
                  </button>
                );
              })
            ) : (
              <span className="text-[13px]" style={{ color: "var(--text-secondary)" }}>
                尚未生成总结版本
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={!hasTranscript}
              onClick={onConfigure ?? (() => setComposerOpen((v) => !v))}
              className="px-3 h-8 rounded-full text-[12.5px] font-medium inline-flex items-center gap-1.5 apple-press cursor-pointer disabled:opacity-45"
              style={{
                backgroundColor: composerOpen ? "var(--accent)" : "var(--accent-soft)",
                color: composerOpen ? "#ffffff" : "var(--accent)",
              }}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              {onConfigure ? "配置文字模型" : item.summaries.length ? "按需求重新生成" : "生成总结"}
            </button>

            {hasTranscript && renderPdfButton(activeSummary?.id)}

            {activeSummary ? (
              <>
                <button
                  type="button"
                  onClick={handleCopy}
                  title="复制 Markdown"
                  className="w-8 h-8 rounded-full flex items-center justify-center apple-press cursor-pointer"
                  style={{
                    backgroundColor: "var(--bg-surface-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  {copied ? (
                    <Check className="w-3.5 h-3.5" style={{ color: "var(--status-success)" }} />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
                <a
                  href={`/api/items/${item.id}/export?type=summary&versionId=${activeSummary.id}`}
                  download
                  title="导出 .md 文件"
                  className="w-8 h-8 rounded-full flex items-center justify-center apple-press"
                  style={{
                    backgroundColor: "var(--bg-surface-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <Download className="w-3.5 h-3.5" />
                </a>
                {item.summaries.length > 1 ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.currentTarget.focus({ preventScroll: true });
                      setDeleting(activeSummary);
                    }}
                    title="删除此版本"
                    className="w-8 h-8 rounded-full flex items-center justify-center apple-press cursor-pointer"
                    style={{
                      backgroundColor: "var(--bg-surface-subtle)",
                      color: "var(--text-tertiary)",
                    }}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                ) : null}
              </>
            ) : null}
          </div>
        </div>

        <AnimatePresence initial={false}>
          {!onConfigure && (composerOpen || (hasTranscript && item.summaries.length === 0)) ? (
            <motion.form
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ type: "spring", bounce: 0, duration: 0.32 }}
              onSubmit={handleGenerate}
              className="overflow-hidden"
            >
              <div className="pt-3.5 border-t space-y-3" style={{ borderColor: "var(--border-hairline)" }}>
                <div className="flex flex-wrap items-center gap-1.5">
                  {PRESET_CHIPS.map((pid) => {
                    const active = selectedPreset === pid;
                    return (
                      <button
                        key={pid}
                        type="button"
                        onClick={() => setSelectedPreset(pid)}
                        className="px-2.5 py-1 rounded-full text-[12px] font-medium apple-press cursor-pointer border"
                        style={{
                          backgroundColor: active ? "var(--accent-soft)" : "var(--bg-surface-subtle)",
                          color: active ? "var(--accent)" : "var(--text-secondary)",
                          borderColor: active ? "var(--accent)" : "transparent",
                        }}
                      >
                        {SUMMARY_PRESET_REGISTRY[pid].label}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => setSelectedPreset("custom")}
                    className="px-2.5 py-1 rounded-full text-[12px] font-medium apple-press cursor-pointer border"
                    style={{
                      backgroundColor:
                        selectedPreset === "custom" ? "var(--accent-soft)" : "var(--bg-surface-subtle)",
                      color: selectedPreset === "custom" ? "var(--accent)" : "var(--text-secondary)",
                      borderColor: selectedPreset === "custom" ? "var(--accent)" : "transparent",
                    }}
                  >
                    纯自定义要求
                  </button>
                </div>

                <textarea
                  value={customInstruction}
                  onChange={(e) => setCustomInstruction(e.target.value)}
                  rows={2}
                  placeholder="输入你的具体总结需求，例如：重点提炼关于 Agent 与硬件生态的判断，并用对比表格整理每个产品案例..."
                  className="w-full px-3.5 py-2.5 rounded-xl text-[13.5px] leading-relaxed resize-y border-0"
                  style={{
                    backgroundColor: "var(--bg-surface-subtle)",
                    color: "var(--text-primary)",
                  }}
                />

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12px]" style={{ color: "var(--text-tertiary)" }}>
                    将生成新版本（v{nextVersion}），完整保留历史版本以便随时切换对比
                  </span>
                  <button
                    type="submit"
                    disabled={generating || !hasTranscript}
                    className="px-4 h-9 rounded-xl text-[13px] font-medium text-white inline-flex items-center gap-1.5 apple-press cursor-pointer disabled:opacity-45"
                    style={{ backgroundColor: "var(--accent)" }}
                  >
                    {generating ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        正在生成新版本...
                      </>
                    ) : (
                      <>
                        <RefreshCw className="w-3.5 h-3.5" />
                        生成 v{nextVersion} 总结稿
                      </>
                    )}
                  </button>
                </div>
              </div>
            </motion.form>
          ) : null}
        </AnimatePresence>
      </div>

      {activeSummary ? (
        <motion.article
          key={activeSummary.id}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2 }}
          className="apple-card rounded-[20px] px-6 py-7 sm:px-9 sm:py-8"
        >
          {activeSummary.stale && (
            <p role="status" className="text-sm mb-4 text-[var(--status-warning)]">
              这份总结基于早期文稿，可能遗漏后续内容。可用当前文稿重新生成。
            </p>
          )}
          <div
            className="mb-5 pb-4 border-b flex flex-wrap items-center justify-between gap-2 text-[12px]"
            style={{ borderColor: "var(--border-hairline)", color: "var(--text-secondary)" }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <Sparkles className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--accent)" }} />
              <span className="truncate" title={activeSummary.instruction}>
                需求：{activeSummary.instruction}
              </span>
            </div>
            <span className="font-mono-num shrink-0 opacity-75">
              {new Date(activeSummary.createdAt).toLocaleTimeString("zh-CN", {
                hour: "2-digit",
                minute: "2-digit",
              })}
            </span>
          </div>

          <div className="echonote-prose">
            <ReactMarkdown
              disallowedElements={["img"]}
              remarkPlugins={[remarkGfm]}
              components={
                !item.hasAudio
                  ? {}
                  : {
                      p: ({ children }) => <p>{renderWithTimestamps(children, onSeekToSec)}</p>,
                      li: ({ children }) => <li>{renderWithTimestamps(children, onSeekToSec)}</li>,
                      strong: ({ children }) => (
                        <strong>{renderWithTimestamps(children, onSeekToSec)}</strong>
                      ),
                      td: ({ children }) => <td>{renderWithTimestamps(children, onSeekToSec)}</td>,
                      h2: ({ children }) => <h2>{renderWithTimestamps(children, onSeekToSec)}</h2>,
                      h3: ({ children }) => <h3>{renderWithTimestamps(children, onSeekToSec)}</h3>,
                      h4: ({ children }) => <h4>{renderWithTimestamps(children, onSeekToSec)}</h4>,
                    }
              }
            >
              {activeSummary.content}
            </ReactMarkdown>
          </div>
        </motion.article>
      ) : (
        <div
          className="apple-card rounded-[20px] p-10 text-center text-[14px]"
          style={{ color: "var(--text-secondary)" }}
        >
          {hasTranscript ? "选择总结风格，生成第一份总结。" : "取得文稿后即可生成总结。"}
        </div>
      )}
    </div>
  );
}
