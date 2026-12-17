import { needsSetup, type EngineGuidance } from "./EngineHint";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { ExternalLink, FileAudio, FileText, Loader2, RotateCw, Square } from "lucide-react";
import {
  ACTIVE_STAGES,
  canRecoverWithSubtitles,
  isUserMedia,
  formatDurationSec,
  type MediaItemDetail,
  type SummaryPresetId,
  type TargetLanguage,
} from "../../shared/domain";
import { pastedTranscriptVtt } from "../../shared/reader";
import { introText, pdfOptions } from "../../shared/pdf";
import { maxMediaBytes, mediaExtensions, mediaLimits } from "../../shared/local-media";
import { proxyCoverUrl, type MediaUpload } from "../lib/api";
import { NoteDetails } from "./NoteDetails";
import { PlatformBadge } from "./PlatformBadge";
import { SourceActions } from "./SourceActions";

import { TranscriptPane } from "./TranscriptPane";

const PdfExportDialog = lazy(() => import("./PdfExportDialog").then((m) => ({ default: m.PdfExportDialog })));
const SummaryPane = lazy(() => import("./SummaryPane").then((m) => ({ default: m.SummaryPane })));

type WorkspaceTab = "summary" | "transcript" | "shownotes";

const TABS: Array<{ id: WorkspaceTab; label: string }> = [
  { id: "transcript", label: "文稿" },
  { id: "summary", label: "AI 总结" },
  { id: "shownotes", label: "节目简介" },
];

interface WorkspaceViewProps extends EngineGuidance {
  item: MediaItemDetail;
  currentAudioSec: number;
  onSeekToSec: (sec: number) => void;
  onRegenerateSummary: (preset: SummaryPresetId, instruction: string) => Promise<void>;
  onDeleteSummary: (summaryId: string) => Promise<void>;
  onCancelTranslation: (lang: TargetLanguage) => Promise<void>;
  onClearCache: () => Promise<void>;
  cookiesBrowser: string;
  onClearVideo: () => Promise<void>;
  onGenerateTranslation: (lang: TargetLanguage, regenerate?: boolean) => Promise<void>;
  onCancelJob: () => Promise<void>;
  onAttachMedia: (upload: MediaUpload) => Promise<void>;
  onAttachSubtitle: (file: File) => Promise<void>;
  onRetryJob: () => Promise<void>;
  onContinueFull: () => Promise<void>;
  onToast: (msg: string) => void;
}

export function WorkspaceView({
  voice,
  writer,
  translator,
  openSettings,
  item,
  currentAudioSec,
  onSeekToSec,
  onRegenerateSummary,
  onDeleteSummary,
  onGenerateTranslation,
  onCancelTranslation,
  onClearCache,
  cookiesBrowser,
  onClearVideo,
  onCancelJob,
  onAttachMedia,
  onAttachSubtitle,
  onRetryJob,
  onContinueFull,
  onToast,
}: WorkspaceViewProps) {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("transcript");
  const [pdf, setPdf] = useState<ReturnType<typeof pdfOptions> | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [pasting, setPasting] = useState(false);
  const [pasteError, setPasteError] = useState("");
  const subtitleFile = useRef<HTMLInputElement>(null);
  const recoverable = canRecoverWithSubtitles(item);
  const verificationRequired = item.stage === "failed" && item.errorCode === "YOUTUBE_VERIFICATION_REQUIRED";
  const waiting = item.stage === "awaiting_media";
  const media = isUserMedia(item) && item.hasAudio;
  const local = item.platform === "local" || item.platform === "local_media";
  const mediaFile = useRef<HTMLInputElement>(null);
  const uploading = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [keepVideo, setKeepVideo] = useState(false);
  useEffect(() => () => uploading.current?.abort(), [item.id]);
  const missingVoice = item.stage === "failed" && item.errorCode === "ASR_SETUP_REQUIRED";
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const isRunning = ACTIVE_STAGES.has(item.stage);
  const cover = proxyCoverUrl(item.coverUrl);

  function pdfButton(summaryId?: string) {
    return (
      <button
        type="button"
        onClick={() => setPdf(pdfOptions(item, { summaryId }))}
        aria-haspopup="dialog"
        className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12.5px] text-[var(--accent)] font-medium cursor-pointer hover:underline px-1 h-8"
      >
        <FileText size={14} aria-hidden />
        导出 PDF
      </button>
    );
  }

  async function attachMedia(file: File) {
    if (
      !file.size ||
      file.size > maxMediaBytes ||
      !mediaExtensions.some((ext) => file.name.toLowerCase().endsWith(ext))
    ) {
      return onToast("请选择支持的音视频文件，" + mediaLimits + "。");
    }
    const controller = new AbortController();
    uploading.current = controller;
    setAttaching(true);
    setProgress(0);
    try {
      await onAttachMedia({ file, keepVideo, signal: controller.signal, onProgress: setProgress });
    } catch (err) {
      if (!controller.signal.aborted) onToast(err instanceof Error ? err.message : "补入音视频失败");
    } finally {
      uploading.current = null;
      setProgress(null);
      setAttaching(false);
    }
  }

  async function attach(source: File | string) {
    setAttaching(true);
    setPasteError("");
    try {
      const file =
        typeof source === "string"
          ? new File([pastedTranscriptVtt(source)], "文稿 " + (item.externalId ?? item.id) + ".vtt", {
              type: "text/vtt",
            })
          : source;
      await onAttachSubtitle(file);
      setActiveTab("transcript");
      setPasting(false);
    } catch (err) {
      const message = err instanceof Error ? err.message : "未能导入字幕";
      if (typeof source === "string") setPasteError(message);
      else onToast(message);
    } finally {
      setAttaching(false);
    }
  }

  return (
    <div className="min-h-full pb-28">
      {pdf && (
        <Suspense fallback={null}>
          <PdfExportDialog item={item} options={pdf} onDismiss={() => setPdf(null)} />
        </Suspense>
      )}
      <div
        className="sticky top-0 z-20 apple-glass border-b"
        style={{ borderColor: "var(--border-hairline)" }}
      >
        <div className="max-w-[820px] mx-auto px-3 sm:px-8 h-[63px] flex items-center justify-between gap-1">
          <div
            className="inline-flex whitespace-nowrap p-1 rounded-[12px]"
            style={{ backgroundColor: "var(--bg-surface-subtle)" }}
            role="tablist"
            aria-label="笔记内容切换"
          >
            {TABS.filter((tab) => !local || tab.id !== "shownotes").map((tab) => {
              const active = activeTab === tab.id;
              const badge =
                tab.id === "summary" && item.summaries.length > 0
                  ? item.summaries.length
                  : tab.id === "transcript" && item.segments.length > 0
                    ? item.segments.length
                    : null;

              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(tab.id)}
                  className="relative px-1.5 sm:px-3.5 py-1.5 rounded-[9px] text-[13.5px] font-medium cursor-pointer transition-colors"
                  style={{
                    color: active ? "var(--text-primary)" : "var(--text-secondary)",
                  }}
                >
                  {active ? (
                    <motion.span
                      layoutId="workspace-active-tab"
                      transition={{ type: "spring", bounce: 0, duration: 0.35 }}
                      className="absolute inset-0 rounded-[9px]"
                      style={{
                        backgroundColor: "var(--bg-surface)",
                        boxShadow: "0 1px 3px rgba(0,0,0,0.08)",
                      }}
                    />
                  ) : null}
                  <span className="relative z-10 inline-flex items-center gap-1.5">
                    {tab.label}
                    {badge !== null ? (
                      <span className="hidden sm:inline text-[11px] font-mono-num opacity-65">{badge}</span>
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>

          <NoteDetails
            item={item}
            summaryError={summaryError}
            voice={voice}
            writer={writer}
            translator={translator}
            openSettings={openSettings}
          />
        </div>
      </div>

      <div className="max-w-[820px] mx-auto px-3 sm:px-8 pt-5 sm:pt-6 space-y-5">
        <header className="flex items-start gap-4 sm:gap-5">
          {cover ? (
            <img
              src={cover}
              alt=""
              className="w-16 h-16 sm:w-20 sm:h-20 rounded-[16px] object-cover shrink-0 border"
              style={{ borderColor: "var(--border-hairline)" }}
            />
          ) : null}

          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <PlatformBadge platform={item.platform} size="md" />
              {item.author ? (
                <span
                  className="text-[13px] font-medium [overflow-wrap:anywhere]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {item.author}
                </span>
              ) : null}
              {item.durationSec ? (
                <span className="text-[12.5px] font-mono-num" style={{ color: "var(--text-tertiary)" }}>
                  · {formatDurationSec(item.durationSec)}
                </span>
              ) : null}
            </div>

            <h1 className="[overflow-wrap:anywhere] text-balance font-display font-semibold text-[1.35rem] sm:text-[1.55rem] leading-[1.26] tracking-[-0.02em]">
              {item.title}
            </h1>
            <div className="empty:hidden flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--text-secondary)]">
              {item.platform !== "local" && item.transcriptSource && (
                <span>
                  {item.transcriptSource === "subtitle"
                    ? item.resolverStrategy === "local_subtitle"
                      ? "本地字幕"
                      : "平台字幕"
                    : item.transcriptSource === "whisper_local"
                      ? "本机语音识别"
                      : "语音服务识别"}

                  {(item.resolverStrategy === "douyin_open_cli" || item.transcriptSource === "whisper_api") &&
                    " · 时间定位可能为估算"}
                </span>
              )}
              <SourceActions
                item={item}
                showPage={!verificationRequired}
                cookiesBrowser={cookiesBrowser}
                onToast={onToast}
                onClearVideo={onClearVideo}
              />
              {(activeTab === "shownotes" || !item.segments.length) &&
                !!(item.segments.length || item.summaries.length || introText(item.shownotesHtml)) &&
                pdfButton()}
              {!local && !media && !!item.cachedAudioBytes && (
                <button
                  className="cursor-pointer"
                  onClick={() => {
                    if (window.confirm("清除本机下载的音轨？文稿和总结会保留，离线回听将不可用。"))
                      void onClearCache().catch((e) => onToast(e.message));
                  }}
                >
                  清理音频缓存 · {(item.cachedAudioBytes / 1048576).toFixed(1)} MB
                </button>
              )}
            </div>
          </div>
        </header>

        {isRunning ? (
          <motion.div
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            className="apple-card rounded-[16px] p-4 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-[13.5px] font-medium">
                <Loader2 className="w-4 h-4 animate-spin" style={{ color: "var(--accent)" }} />
                <span>{item.progressMessage || "处理中..."}</span>
              </div>
              <div className="flex items-center gap-2.5">
                <span
                  className="text-[12.5px] font-mono-num font-semibold"
                  style={{ color: "var(--accent)" }}
                >
                  {item.progressPercent}%
                </span>
                <button
                  type="button"
                  onClick={() => void onCancelJob()}
                  className="px-2.5 h-7 rounded-full text-[12px] font-medium inline-flex items-center gap-1 apple-press cursor-pointer"
                  style={{
                    backgroundColor: "var(--bg-surface-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <Square className="w-3 h-3 fill-current" />
                  {media && item.stage === "transcribing" ? "暂停转写" : "停止"}
                </button>
              </div>
            </div>

            <div
              className="h-1.5 w-full rounded-full overflow-hidden"
              style={{ backgroundColor: "var(--bg-surface-subtle)" }}
            >
              <motion.div
                className="h-full rounded-full"
                style={{ backgroundColor: "var(--accent)" }}
                animate={{ width: `${Math.max(4, item.progressPercent)}%` }}
                transition={{ type: "spring", bounce: 0, duration: 0.45 }}
              />
            </div>
          </motion.div>
        ) : null}

        {waiting || item.stage === "failed" || item.stage === "cancelled" ? (
          <div className="apple-card rounded-2xl p-4 flex flex-wrap items-center gap-2">
            <div
              className={recoverable || verificationRequired ? "w-full" : "flex-1 min-w-[min(100%,230px)]"}
            >
              <p className="font-medium text-[14px]">
                {pasting
                  ? "粘贴文稿"
                  : waiting
                    ? "视频号链接已保存"
                    : item.stage === "cancelled"
                      ? "处理已暂停"
                      : "导入未完成"}
              </p>
              {!pasting && (
                <p className="text-[13px] leading-relaxed text-[var(--text-secondary)] mt-1">
                  {waiting ? (
                    <>
                      分享页未提供可下载的音视频，请在微信中观看。补入你有权使用的文件后，将转写
                      {item.attachmentMaxMinutes ? "前 " + item.attachmentMaxMinutes + " 分钟" : "完整音频"}
                      。也可直接补入字幕或文稿。总结和翻译可在文稿保存后手动生成。
                    </>
                  ) : verificationRequired ? (
                    <>
                      <a
                        href={item.sourceUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex gap-1 items-center text-[var(--accent)] hover:underline"
                      >
                        前往 YouTube 验证
                        <ExternalLink size={13} aria-hidden />
                      </a>
                      后再手动重试。如需使用登录态，请在
                      <button
                        type="button"
                        className="cursor-pointer text-[var(--accent)] hover:underline"
                        onClick={() => openSettings("platform")}
                      >
                        浏览器授权设置
                      </button>
                      中选择同一浏览器。
                    </>
                  ) : recoverable ? (
                    "请按 YouTube 提示等待后再重试。"
                  ) : item.errorCode === "ASR_REPETITIVE_TRANSCRIPT" ? (
                    <>
                      这段音频只识别出重复的短句。请回听音轨，或
                      <button
                        type="button"
                        className="cursor-pointer text-[var(--accent)] hover:underline"
                        onClick={() => openSettings("asr")}
                      >
                        更换语音模型
                      </button>
                      后重试。已完成的片段会保留。
                    </>
                  ) : (
                    "可在「任务详情」中查看原因。"
                  )}
                  {recoverable && !waiting && "也可补入字幕或文稿。"}
                </p>
              )}
            </div>
            {recoverable && !pasting && (
              <>
                {waiting && (
                  <>
                    <input
                      ref={mediaFile}
                      type="file"
                      accept={mediaExtensions.join(",")}
                      hidden
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        event.target.value = "";
                        if (file) void attachMedia(file);
                      }}
                    />
                    <button
                      type="button"
                      disabled={attaching}
                      onClick={() => mediaFile.current?.click()}
                      className="apple-press inline-flex items-center gap-1.5 cursor-pointer rounded-full px-3 h-9 bg-[var(--accent)] text-[13px] text-white font-medium"
                    >
                      <FileAudio size={15} />
                      {progress === null
                        ? "补充音视频"
                        : progress < 100
                          ? "上传中 " + progress + "%"
                          : "提取音轨中…"}
                    </button>
                    {progress !== null && (
                      <button
                        type="button"
                        className="text-[13px] cursor-pointer"
                        onClick={() => uploading.current?.abort()}
                      >
                        取消上传
                      </button>
                    )}
                  </>
                )}
                <input
                  ref={subtitleFile}
                  type="file"
                  accept=".srt,.vtt"
                  hidden
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) void attach(file);
                  }}
                />
                <button
                  type="button"
                  disabled={attaching}
                  onClick={() => subtitleFile.current?.click()}
                  className={
                    "apple-press inline-flex items-center gap-1.5 cursor-pointer rounded-full px-3 h-9 text-[13px] font-medium " +
                    (waiting ? "bg-[var(--bg-surface-subtle)]" : "bg-[var(--accent)] text-white")
                  }
                >
                  <FileText size={15} />
                  {attaching && progress === null ? "正在导入…" : "导入本地字幕"}
                </button>
                <button
                  type="button"
                  disabled={attaching}
                  onClick={() => setPasting(true)}
                  className="apple-press cursor-pointer rounded-full px-3 h-9 bg-[var(--bg-surface-subtle)] text-[13px] font-medium"
                >
                  粘贴文稿
                </button>
                {waiting && (
                  <label className="flex w-full items-center gap-2 text-[13px] text-[var(--text-secondary)]">
                    <input
                      type="checkbox"
                      disabled={attaching}
                      checked={keepVideo}
                      onChange={(event) => setKeepVideo(event.target.checked)}
                    />
                    同时保留原视频副本，便于日后下载
                  </label>
                )}
              </>
            )}
            {recoverable && pasting ? (
              <form
                className="w-full space-y-3 text-[13px]"
                onSubmit={(e) => {
                  e.preventDefault();
                  void attach(String(new FormData(e.currentTarget).get("transcript") ?? ""));
                }}
              >
                <p className="text-[var(--text-secondary)]">
                  从视频的文字记录中复制有权使用的内容，保留时间戳。每段到下一段开始时结束，末段按 3 秒估算。
                </p>
                <textarea
                  autoFocus
                  required
                  name="transcript"
                  aria-label="带时间戳的文稿"
                  rows={6}
                  maxLength={2097152}
                  onChange={() => setPasteError("")}
                  readOnly={attaching}
                  placeholder={"0:00 第一句话。\n0:05 第二句话。"}
                  className="block w-full rounded-xl bg-[var(--bg-surface-subtle)] p-3 text-[14px] leading-relaxed"
                />
                {pasteError && (
                  <p role="alert" className="text-[var(--status-danger)]">
                    {pasteError}
                  </p>
                )}
                <div className="flex justify-end items-center gap-3">
                  <button
                    type="button"
                    disabled={attaching}
                    className="cursor-pointer h-9 px-3"
                    onClick={() => {
                      setPasting(false);
                      setPasteError("");
                    }}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={attaching}
                    className="apple-press rounded-full px-4 h-9 cursor-pointer bg-[var(--accent)] text-white font-medium"
                  >
                    {attaching ? "保存中…" : "保存到原笔记"}
                  </button>
                </div>
              </form>
            ) : waiting ? null : (
              <button
                type="button"
                disabled={attaching}
                onClick={() => {
                  if (missingVoice && needsSetup(voice)) return openSettings("asr");
                  if (
                    !media &&
                    (voice.remote || writer.remote || translator.remote) &&
                    !window.confirm(
                      "按原选项重新运行可能向已配置的远程服务发送音频或文稿，并产生费用。继续吗？"
                    )
                  )
                    return;
                  void onRetryJob().catch((err) => onToast(err instanceof Error ? err.message : "未能重试"));
                }}
                className="px-3.5 h-8 rounded-full text-[12.5px] font-medium text-white inline-flex items-center gap-1.5 apple-press cursor-pointer"
                style={
                  recoverable ? { color: "var(--text-secondary)" } : { backgroundColor: "var(--accent)" }
                }
              >
                <RotateCw className="w-3.5 h-3.5" />
                {recoverable || verificationRequired
                  ? "手动重试"
                  : missingVoice && needsSetup(voice)
                    ? "去设置"
                    : media && item.stage === "cancelled"
                      ? "继续转写"
                      : "重新运行"}
              </button>
            )}
          </div>
        ) : null}

        {activeTab === "summary" ? (
          <Suspense fallback={<p role="status">正在打开总结…</p>}>
            <SummaryPane
              item={item}
              renderPdfButton={pdfButton}
              onConfigure={needsSetup(writer) ? () => openSettings("llm") : undefined}
              onRegenerate={async (preset, instruction) => {
                if (writer.remote && !window.confirm(writer.hint + " 确认发送文稿生成总结吗？"))
                  return false as const;
                setSummaryError(null);
                try {
                  await onRegenerateSummary(preset, instruction);
                } catch (err) {
                  setSummaryError(err instanceof Error ? err.message : "未能生成总结");
                  onToast("总结未完成，请查看任务详情");
                  return false as const;
                }
              }}
              onDeleteVersion={onDeleteSummary}
              onSeekToSec={onSeekToSec}
              onToast={onToast}
            />
          </Suspense>
        ) : null}

        {!recoverable && (
          <div hidden={activeTab !== "transcript"}>
            <TranscriptPane
              translator={translator}
              onExportPdf={(mode, lang) => setPdf(pdfOptions(item, { mode, lang }))}
              openSettings={openSettings}
              onGenerateTranslation={onGenerateTranslation}
              onCancelTranslation={onCancelTranslation}
              item={item}
              currentAudioSec={currentAudioSec}
              onSeekToSec={onSeekToSec}
              onContinueFull={async () => {
                if (needsSetup(voice)) return openSettings("asr");
                if (!media && voice.remote && !window.confirm(voice.hint + " 继续转写吗？")) return;
                try {
                  await onContinueFull();
                } catch (err) {
                  onToast(err instanceof Error ? err.message : "续转失败");
                }
              }}
              onToast={onToast}
            />
          </div>
        )}

        {activeTab === "shownotes" ? (
          <div className="apple-card rounded-[20px] px-6 py-7 sm:px-9 sm:py-8">
            {item.shownotesHtml ? (
              <div
                className="echonote-prose echonote-shownotes"
                dangerouslySetInnerHTML={{ __html: item.shownotesHtml }}
              />
            ) : (
              <p className="text-[14px] text-center" style={{ color: "var(--text-secondary)" }}>
                该链接未提供文字简介或 Shownotes。
              </p>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
