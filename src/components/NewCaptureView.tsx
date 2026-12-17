import { acceptsLink, blockedPlatformHint } from "../../shared/platform-policy";
import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import { ArrowRight, AudioLines, ClipboardPaste, FileText, FileUp, Loader2 } from "lucide-react";
import {
  PLATFORMS,
  SUMMARY_PRESET_REGISTRY,
  TARGET_LANGUAGE_REGISTRY,
  TARGET_LANGUAGES,
  type SummaryPresetId,
  type TargetLanguage,
} from "../../shared/domain";
import { parseMediaUrl } from "../../shared/url-parser";
import { maxMediaBytes, mediaExtensions, mediaLimits } from "../../shared/local-media";
import type { CapturePayload } from "../lib/api";
import { EngineHint, needsSetup, type EngineGuidance } from "./EngineHint";
import { PlatformBadge } from "./PlatformBadge";

interface NewCaptureViewProps extends EngineGuidance {
  onSubmit: (payload: CapturePayload) => Promise<void>;
  submitting: boolean;
}

const example = `WEBVTT

00:00:00.000 --> 00:00:07.000
把一次散步记录下来，第一步是停下来听。清晨的菜场里，卷帘门刚刚拉开。

00:00:07.000 --> 00:00:16.500
从街口向东走，沿途的鸟鸣被车站的报站声盖住。你能分辨这里有多少种声音吗？

00:00:16.500 --> 00:00:25.000
过桥之后，水声又回来了。我在声音地图上标了三个地点，准备下雨天再走一遍。
`;

const presets: SummaryPresetId[] = [
  "deep-notes",
  "action-list",
  "tech-breakdown",
  "quick-brief",
  "knowledge-card",
];
const selectClass = "w-full h-10 px-3 rounded-xl text-[13px] border-0 disabled:opacity-45";
const subtle = { backgroundColor: "var(--bg-surface-subtle)", color: "var(--text-primary)" };
const secondary = { color: "var(--text-secondary)" };
const accent = { color: "var(--accent)" };

export function NewCaptureView({
  onSubmit,
  submitting,
  voice,
  writer,
  translator,
  openSettings,
}: NewCaptureViewProps) {
  const [input, setInput] = useState("");
  const [preset, setPreset] = useState<SummaryPresetId>("deep-notes");
  const [autoSummarize, setAutoSummarize] = useState(false);
  const [autoTranslate, setAutoTranslate] = useState(false);
  const [targetLang, setTargetLang] = useState<TargetLanguage>("en");
  const [maxMinutes, setMaxMinutes] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const mediaPicker = useRef<HTMLInputElement>(null);
  const [keepVideo, setKeepVideo] = useState(false);
  const mediaUpload = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  useEffect(() => () => mediaUpload.current?.abort(), []);
  const parsed = useMemo(() => (input.trim() ? parseMediaUrl(input) : null), [input]);
  const modelMissing =
    autoSummarize && needsSetup(writer)
      ? "llm"
      : autoTranslate && needsSetup(translator)
        ? "translation"
        : null;
  const unsupported = parsed?.ok && !acceptsLink(parsed.value.platform);
  const wechat = parsed?.ok && parsed.value.platform === "wechat";
  const issue = error || (unsupported ? blockedPlatformHint : parsed && !parsed.ok ? parsed.message : null);

  async function submit(payload: CapturePayload) {
    if (submitting) return;
    setError(null);
    try {
      await onSubmit(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function uploadMedia(file: File) {
    if (!file.size || file.size > maxMediaBytes)
      return setError("请选择有效的音视频文件，" + mediaLimits + "。");
    if (!mediaExtensions.some((extension) => file.name.toLowerCase().endsWith(extension))) {
      return setError("支持的音视频格式为 " + mediaExtensions.join("、"));
    }
    const controller = new AbortController();
    mediaUpload.current = controller;
    setProgress(0);
    try {
      await submit({ file, keepVideo, signal: controller.signal, onProgress: setProgress });
    } finally {
      mediaUpload.current = null;
      setProgress(null);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (modelMissing) return openSettings(modelMissing);
    if (!parsed?.ok || unsupported) return;
    if (voice.state === "unknown") return openSettings("asr");
    const remote = [voice, autoSummarize && writer, autoTranslate && translator].flatMap((status) =>
      status && status.remote ? [status.hint] : []
    );
    if (remote.length && !window.confirm([...new Set(remote), "确认按上述设置处理吗？"].join("\n"))) return;
    void submit({ input, summaryPreset: preset, autoSummarize, autoTranslate, targetLang, maxMinutes });
  }

  return (
    <div className="min-h-full flex flex-col items-center justify-center px-4 py-8 sm:px-8 sm:py-12">
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25 }}
        className="w-full max-w-[710px]"
      >
        <div className="text-center mb-7">
          <div className="inline-flex items-center gap-2 text-[13px] font-medium mb-3" style={accent}>
            <AudioLines className="w-5 h-5" /> 本地优先 · 模型可选
            {import.meta.env.MODE === "preview" && " · 独立预览库"}
          </div>
          <h1 className="font-display font-semibold tracking-[-0.035em] leading-tight text-[26px] sm:text-[36px]">
            把播客与视频变成文字笔记
          </h1>
          <p className="mt-3 text-[14px] leading-relaxed" style={secondary}>
            优先读取字幕，缺少字幕时再转写音频。文稿保存后，随时可以总结或翻译。
          </p>
        </div>
        <form
          onSubmit={handleSubmit}
          className="apple-card rounded-[22px] px-4 py-5 sm:px-6 sm:py-6 space-y-5"
        >
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="media-url-input" className="text-[14px] font-medium">
                视频或播客链接
              </label>
              <div className="flex items-center gap-2">
                {parsed?.ok && <PlatformBadge platform={parsed.value.platform} size="sm" />}
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      setInput(await navigator.clipboard.readText());
                      setError(null);
                    } catch {
                      setError("无法读取剪贴板，请直接粘贴到输入框。");
                    }
                  }}
                  className="inline-flex items-center gap-1 text-[13px] cursor-pointer"
                  style={accent}
                >
                  <ClipboardPaste className="w-3.5 h-3.5" />
                  粘贴
                </button>
              </div>
            </div>
            <div className="flex flex-col sm:flex-row gap-2.5">
              <input
                id="media-url-input"
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  setError(null);
                }}
                placeholder="粘贴链接或分享口令"
                autoComplete="off"
                spellCheck={false}
                className="flex-1 min-w-0 min-h-12 px-4 rounded-[14px] text-[15px] border-0"
                style={subtle}
              />
              <button
                type="submit"
                disabled={submitting || !!unsupported || (!input.trim() && !modelMissing)}
                style={{ backgroundColor: "var(--accent)" }}
                className="h-12 px-5 rounded-[14px] font-medium text-[15px] text-white inline-flex items-center justify-center gap-1.5 shrink-0 apple-press cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    正在提交
                  </>
                ) : (
                  <>
                    {modelMissing === "translation"
                      ? "设置翻译模型"
                      : modelMissing
                        ? "设置文字模型"
                        : wechat ? "导入视频号" : "获取文稿"}
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </div>
            {issue && (
              <p role="alert" className="text-[13px]" style={{ color: "var(--status-danger)" }}>
                {issue}
              </p>
            )}
            {wechat && !issue && (
              <p className="text-[13px]" style={secondary}>
                仅限微信内观看时，先保存标题、作者和简介。你可以在同一条笔记里补入音视频、字幕或带时间戳的文稿。
              </p>
            )}
            <div className="flex items-center gap-1.5 flex-wrap">
              {PLATFORMS.filter(acceptsLink).map((p) => (
                <PlatformBadge key={p} platform={p} size="sm" />
              ))}
            </div>
          </div>

          <div className="border-t pt-4 space-y-3.5" style={{ borderColor: "var(--border-hairline)" }}>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3.5">
              <div className="col-span-2 sm:col-span-1">
                <label htmlFor="range-select" className="flex h-5 items-center text-[13px] font-medium mb-2">
                  音频转写范围
                </label>
                <select
                  id="range-select"
                  value={maxMinutes}
                  onChange={(e) => setMaxMinutes(Number(e.target.value))}
                  className={selectClass}
                  style={subtle}
                >
                  <option value={0}>完整音频</option>
                  <option value={10}>前 10 分钟</option>
                  <option value={20}>前 20 分钟</option>
                </select>
              </div>
              <div>
                <label className="flex h-5 gap-2 items-center text-[13px] font-medium mb-2 cursor-pointer">
                  <input
                    type="checkbox"
                    id="auto-summary-check"
                    className="w-4 h-4 accent-[#0071e3]"
                    checked={autoSummarize}
                    onChange={(e) => setAutoSummarize(e.target.checked)}
                  />
                  AI 总结
                </label>
                <select
                  id="preset-select"
                  aria-label="总结风格"
                  disabled={!autoSummarize}
                  value={preset}
                  onChange={(e) => setPreset(e.target.value as SummaryPresetId)}
                  className={selectClass}
                  style={subtle}
                >
                  {presets.map((p) => (
                    <option key={p} value={p}>
                      {SUMMARY_PRESET_REGISTRY[p].label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="flex h-5 gap-2 items-center text-[13px] font-medium mb-2 cursor-pointer">
                  <input
                    type="checkbox"
                    id="auto-translate-check"
                    className="w-4 h-4 accent-[#0071e3]"
                    checked={autoTranslate}
                    onChange={(e) => setAutoTranslate(e.target.checked)}
                  />
                  自动翻译
                </label>
                <select
                  id="translate-select"
                  aria-label="目标语言"
                  disabled={!autoTranslate}
                  value={targetLang}
                  onChange={(e) => setTargetLang(e.target.value as TargetLanguage)}
                  className={selectClass}
                  style={subtle}
                >
                  {TARGET_LANGUAGES.map((l) => (
                    <option key={l} value={l}>
                      {TARGET_LANGUAGE_REGISTRY[l].shortLabel}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div aria-live="polite" className="space-y-1">
              <EngineHint task="asr" status={voice} openSettings={openSettings} />
              {autoTranslate && (
                <EngineHint task="translation" status={translator} openSettings={openSettings} />
              )}
              {autoSummarize && <EngineHint task="llm" status={writer} openSettings={openSettings} />}
            </div>
          </div>
        </form>
        <div className="mt-5 px-2 text-center text-[13px]" style={secondary}>
          <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 mb-2">
            <input
              type="file"
              aria-label="选择本地音视频"
              accept={mediaExtensions.join(",")}
              hidden
              ref={mediaPicker}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void uploadMedia(file);
              }}
            />
            <button
              type="button"
              disabled={submitting}
              onClick={() => (needsSetup(voice) ? openSettings("asr") : mediaPicker.current?.click())}
              className="inline-flex gap-1.5 items-center font-medium cursor-pointer py-1"
              style={accent}
            >
              <AudioLines className="w-4 h-4" />
              导入本地音视频
            </button>
            <input
              type="file"
              accept=".srt,.vtt"
              hidden
              ref={filePicker}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void submit(file);
              }}
            />
            <button
              type="button"
              disabled={submitting}
              onClick={() => filePicker.current?.click()}
              className="inline-flex gap-1.5 items-center font-medium cursor-pointer py-1"
              style={accent}
            >
              <FileUp className="w-4 h-4" />
              导入本地字幕
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void submit(new File([example], "示例 · 城市的声音地图.vtt"))}
              className="inline-flex gap-1.5 items-center font-medium cursor-pointer py-1"
              style={accent}
            >
              <FileText className="w-4 h-4" />
              打开示例文稿
            </button>
          </div>
          {progress !== null && (
            <div role="status" className="flex items-center justify-center gap-3 mb-2">
              {progress === 100 ? "正在本机检查文件并提取音轨…" : "正在导入本机 " + progress + "%"}
              <button type="button" style={accent} onClick={() => mediaUpload.current?.abort()}>
                取消导入
              </button>
            </div>
          )}
          <label className="inline-flex items-center gap-1.5 cursor-pointer mb-2">
            <input type="checkbox" disabled={submitting} checked={keepVideo}
              onChange={(e) => setKeepVideo(e.target.checked)} />
            保留原视频副本，供日后下载（额外占用本机空间）
          </label>
          <p className="text-[12px] leading-relaxed mb-1">
            MP3、WAV、MP4、MOV 等音视频{mediaLimits}。提取并转写首条音轨。
            {needsSetup(voice)
              ? "请先配置语音转写。"
              : voice.remote
                ? "发送到外部服务前会先确认。"
                : "在本机处理。"}
          </p>
          <p className="text-[12px]">
            支持 UTF-8 的 SRT / VTT，最大 2 MiB。字幕和示例仅保存到本机，不自动调用模型。
          </p>
        </div>
      </motion.div>
    </div>
  );
}
