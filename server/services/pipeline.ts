import { translationSettings } from "../../shared/engines";
import { isUserMedia } from "../../shared/domain";
import { statSync } from "node:fs";
import { join } from "node:path";
import type {
  AppSettings,
  SummaryPresetId,
  SummaryVersion,
  TargetLanguage,
  TranslationRecord,
} from "../../shared/domain";
import { EchoNoteStore, type ImportOptions } from "../db/store";
import { ItemEventBus } from "./event-bus";
import {
  alignPresetTranslationSegments,
  downloadAudioToLocal,
  MediaResolveError,
  resolveMediaMetadata,
} from "../adapters/platforms/resolver";
import { RepetitiveTranscriptError, transcribeAudioInChunks } from "../adapters/asr/transcriber";
import {
  generateBatchedTranslation,
  generateStructuredSummary,
  getTranslationBatchSize,
  LlmClientError,
} from "../adapters/llm/client";

export type PipelineRunOptions = ImportOptions;

class AsrSetupError extends Error {
  readonly code = "ASR_SETUP_REQUIRED";
}

function requireTranscriptionEngine(settings: AppSettings): void {
  const missing = ["ffmpeg", "ffprobe"].filter((name) => !Bun.which(name));
  if (settings.asrProvider === "local_whisper") {
    if (!Bun.which("whisper-cli")) missing.push("whisper-cli");
    if (!statSync(settings.whisperModelPath, { throwIfNoEntry: false })?.isFile()) {
      missing.push("Whisper 模型文件");
    }
  } else {
    if (!settings.asrBaseUrl.trim()) missing.push("语音服务地址");
    if (!settings.asrModel.trim()) missing.push("语音模型名称");
    if (!settings.asrApiKey.trim()) missing.push("语音服务密钥");
  }
  if (missing.length) {
    throw new AsrSetupError(
      `音频转写还缺少${missing.join("、")}。请在「引擎设置」中配置语音转写，再重试这条笔记。`
    );
  }
}

function importFailure(err: unknown, code: "CONTINUE_FAILED" | "PIPELINE_ERROR") {
  if (err instanceof MediaResolveError) return { code: err.code, message: err.message, step: err.step };
  if (err instanceof AsrSetupError) return { code: err.code, message: err.message, step: "检查语音引擎" };
  if (err instanceof RepetitiveTranscriptError)
    return { code: err.code, message: err.message, step: "音频转写" };
  if (
    err instanceof Error &&
    /^(?:语音服务请求失败（HTTP \d+），|未识别到语音|语音转写未产出|本地 whisper-cli 转写失败|FFmpeg 未能读取音轨|媒体地址不在平台允许范围内)/.test(
      err.message
    )
  )
    return { code, message: err.message };
  return { code, message: "未能完成导入。请检查网络、媒体格式和语音服务，或改用本地字幕。" };
}

const modelFailureReasons: Record<string, string> = {
  LLM_NO_MODEL: "未选择模型",
  LLM_NO_KEY: "未填写密钥",
  LLM_AUTH_ERROR: "请检查密钥或访问权限",
  LLM_QUOTA_ERROR: "服务限流或额度不足",
  LLM_NETWORK_ERROR: "无法连接模型服务",
  LLM_EMPTY: "模型未返回内容",
  TRANSLATION_SCRIPT_MISMATCH: "未返回完整的目标语言译文",
  TRANSLATION_REPETITION: "译文出现原文没有的重复句，请重试或更换模型",
};

export function modelFailure(task: "总结" | "翻译", error: unknown): string {
  if (error instanceof LlmClientError && ["TASK_CANCELLED", "TRANSLATION_STALE"].includes(error.code)) {
    return error.message;
  }
  const reason = error instanceof LlmClientError ? modelFailureReasons[error.code] : undefined;
  return `${task}失败（${reason ?? "请检查文字模型配置"}）`;
}

export class PipelineOrchestrator {
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly translationControllers = new Map<string, AbortController>();

  constructor(
    private readonly store: EchoNoteStore,
    public readonly bus: ItemEventBus
  ) {}

  isRunning(itemId: string): boolean {
    return this.activeControllers.has(itemId);
  }

  cancel(itemId: string): boolean {
    const ctrl = this.activeControllers.get(itemId);
    if (!ctrl) return false;
    ctrl.abort();
    return true;
  }

  cancelTranslation(itemId: string, lang: TargetLanguage): boolean {
    const ctrl = this.translationControllers.get(`${itemId}:${lang}`);
    if (!ctrl || ctrl.signal.aborted) return false;
    ctrl.abort();
    return true;
  }

  continueFullTranscription(itemId: string, retry?: PipelineRunOptions): boolean {
    if (this.activeControllers.has(itemId)) return false;
    const item = this.store.getItemDetail(itemId);
    if (!item || !item.localAudioPath) return false;
    const localMedia = isUserMedia(item);
    if (localMedia && !statSync(item.localAudioPath, { throwIfNoEntry: false })?.isFile()) return false;
    const completed = item.durationSec && item.transcribedSec === item.durationSec;
    if (completed && item.segments.length > 0 && item.stage === "ready") return false;

    const ctrl = new AbortController();
    this.activeControllers.set(itemId, ctrl);
    const startFromSec =
      item.transcribedSec != null
        ? completed && !item.segments.length
          ? 0
          : item.transcribedSec
        : item.segments.length > 0
          ? Math.floor((item.segments[item.segments.length - 1]?.endMs ?? 0) / 1000)
          : 0;

    this.runContinuation(
      itemId,
      item.localAudioPath,
      item.title,
      item.durationSec,
      startFromSec,
      ctrl.signal,
      localMedia,
      retry
    )
      .catch(() => {
        console.error(`[echonote] continuation unexpected error (${itemId})`);
      })
      .finally(() => {
        if (this.activeControllers.get(itemId) === ctrl) {
          this.activeControllers.delete(itemId);
        }
      });
    return true;
  }

  private tryPersistTerminalStage(
    itemId: string,
    stage: "cancelled" | "failed",
    message: string,
    error: { code: string; message: string; step?: string } | null
  ): boolean {
    if (!this.store.getItemDetail(itemId)) return false;
    try {
      this.store.transitionStage(itemId, stage, 0, message, error);
      return true;
    } catch {
      return false;
    }
  }

  private async runContinuation(
    itemId: string,
    localAudioPath: string,
    title: string,
    durationSec: number | null,
    startFromSec: number,
    signal: AbortSignal,
    localMedia: boolean,
    retry?: PipelineRunOptions
  ): Promise<void> {
    try {
      const settings = this.store.getSettings();
      const workDir = join(this.store.audioRoot, itemId);
      this.emitProgress(itemId, "transcribing", 30, startFromSec ? "正在继续转写剩余音频…" : "正在转写音频…");
      requireTranscriptionEngine(settings);
      let runningCount = this.store.getItemDetail(itemId)?.segments.length ?? 0;

      const result = await transcribeAudioInChunks({
        sourceAudioPath: localAudioPath,
        workDir,
        settings,
        titleHint: title,
        durationSecHint: durationSec,
        maxMinutes: retry?.maxMinutes ? (retry.maxMinutes * 60 - startFromSec) / 60 : 0,
        startFromSec,
        signal,
        onChunkDone: ({ chunkIndex, totalChunks, segments, endSec, totalDurationSec }) => {
          if (chunkIndex === 1)
            this.store.updateMetadata(itemId, {
              durationSec: totalDurationSec,
              transcriptSource: settings.asrProvider === "local_whisper" ? "whisper_local" : "whisper_api",
            });
          const saved = this.store.saveMediaChunk(itemId, segments, endSec);
          runningCount += saved.length;
          const pct = Math.round(30 + (chunkIndex / Math.max(1, totalChunks)) * 65);
          this.emitProgress(
            itemId,
            "transcribing",
            pct,
            `转写进度 ${chunkIndex}/${totalChunks} 段（累计 ${runningCount} 条时间轴段落）`,
            false
          );
          if (saved.length > 0) {
            this.bus.emit({
              type: "segments_appended",
              itemId,
              totalSegments: runningCount,
              newSegments: saved,
            });
          }
        },
      });

      if (!runningCount) throw new Error("未识别到语音，请检查音轨内容或更换语音模型后重试。");
      this.store.updateMetadata(itemId, {
        transcriptSource: result.transcriptSource,
        durationSec: result.totalDurationSec || durationSec,
        sourceLanguage: result.detectedLanguage,
      });
      if (retry) {
        await this.runOptionalTasks(itemId, settings, retry, signal);
        return;
      }
      this.emitProgress(itemId, "ready", 100, "转写完成，可以阅读、总结或翻译文稿");
      this.bus.emit({ type: "done", itemId, stage: "ready" });
    } catch (err) {
      const isCancelled = signal.aborted || (err instanceof Error && err.message === "CANCELLED");
      if (isCancelled) {
        if (
          this.tryPersistTerminalStage(
            itemId,
            "cancelled",
            localMedia ? "已暂停转写，已完成的片段已保存。" : "续转已取消",
            null
          )
        ) {
          this.bus.emit({ type: "done", itemId, stage: "cancelled" });
        }
        return;
      }
      const failure = importFailure(err, "CONTINUE_FAILED");
      const { code, message } = failure;
      if (this.tryPersistTerminalStage(itemId, "failed", message, failure)) {
        this.bus.emit({ type: "error", itemId, code, message });
        this.bus.emit({ type: "done", itemId, stage: "failed" });
      }
    }
  }

  startPipeline(itemId: string, options: PipelineRunOptions): void {
    if (this.activeControllers.has(itemId)) return;
    const ctrl = new AbortController();
    this.activeControllers.set(itemId, ctrl);

    this.runInternal(itemId, options, ctrl.signal)
      .catch(() => {
        console.error(`[echonote] pipeline unexpected error (${itemId})`);
      })
      .finally(() => {
        if (this.activeControllers.get(itemId) === ctrl) {
          this.activeControllers.delete(itemId);
        }
      });
  }

  private emitProgress(
    itemId: string,
    stage: Parameters<EchoNoteStore["transitionStage"]>[1],
    percent: number,
    message: string,
    transition = true
  ): void {
    if (transition) {
      this.store.transitionStage(itemId, stage, percent, message, null);
    } else {
      this.store.updateProgress(itemId, percent, message);
    }
    this.bus.emit({ type: "progress", itemId, stage, percent, message });
  }

  private async runOptionalTasks(
    itemId: string,
    settings: AppSettings,
    options: PipelineRunOptions,
    signal: AbortSignal
  ) {
    const refreshed = this.store.getItemDetail(itemId);
    if (!refreshed || refreshed.segments.length === 0) {
      throw new Error("语音转写未产出有效文字内容，请检查音频是否静音或更换转写模型。");
    }

    const failures: string[] = [];
    if (options.autoSummarize !== false) {
      this.emitProgress(itemId, "summarizing", 78, "正在生成 AI 总结稿...");
      try {
        await this.createSummary(itemId, refreshed.transcriptRevision, {
          settings,
          durationSec: refreshed.durationSec,
          segments: refreshed.segments,
          preset: options.summaryPreset,
          instruction: options.summaryInstruction ?? "",
          signal,
          onProgress: (p, msg) => {
            const mapped = Math.round(78 + (p / 100) * 18);
            this.emitProgress(itemId, "summarizing", mapped, msg, false);
          },
        });
      } catch (err) {
        signal.throwIfAborted();
        failures.push(modelFailure("总结", err));
      }
    }

    signal.throwIfAborted();
    if (options.autoTranslate) {
      const autoLang = options.targetLang ?? (refreshed.sourceLanguage === "zh" ? "en" : "zh");
      const alreadyHasTranslation = refreshed.translations.some((t) => t.targetLang === autoLang && !t.stale);
      if (!alreadyHasTranslation) {
        this.emitProgress(itemId, "summarizing", 96, "正在生成翻译稿...");
        try {
          await this.generateTranslationSync(itemId, autoLang, signal, settings);
        } catch (err) {
          signal.throwIfAborted();
          if (!(err instanceof LlmClientError && err.code === "TASK_REPLACED")) {
            failures.push(modelFailure("翻译", err));
          }
        }
      }
    }

    signal.throwIfAborted();
    const message = failures.length
      ? `文稿已保存，${failures.join("，")}。可在笔记中单独重试。`
      : "文稿已就绪";
    this.emitProgress(itemId, "ready", 100, message);
    this.bus.emit({ type: "done", itemId, stage: "ready" });
  }

  private async runInternal(itemId: string, options: PipelineRunOptions, signal: AbortSignal): Promise<void> {
    try {
      const item = this.store.getItemDetail(itemId);
      if (!item || item.platform === "local" || item.platform === "local_media") return;

      const settings = this.store.getSettings();
      if (item.segments.length) {
        this.emitProgress(itemId, "resolving", 75, "保留已有文稿，重试后续任务…");
      } else {
        const workDir = join(this.store.audioRoot, itemId);
        this.emitProgress(itemId, "resolving", 6, "正在解析链接元数据与音轨...");

        const resolved = await resolveMediaMetadata(
          item.platform,
          item.sourceUrl,
          workDir,
          settings.cookiesBrowser,
          signal
        );

        this.store.updateMetadata(itemId, {
          title: resolved.title,
          author: resolved.author,
          coverUrl: resolved.coverUrl,
          durationSec: resolved.durationSec,
          audioUrl: resolved.audioUrl,
          shownotesHtml: resolved.shownotesHtml,
          sourceLanguage: resolved.sourceLanguage,
          resolverStrategy: resolved.resolverStrategy,
        });

        this.bus.emit({
          type: "metadata",
          itemId,
          title: resolved.title,
          author: resolved.author,
          coverUrl: resolved.coverUrl,
          durationSec: resolved.durationSec,
          resolverStrategy: resolved.resolverStrategy,
        });

        if (signal.aborted) throw new Error("CANCELLED");

        if (resolved.resolverStrategy === "wechat_preview") {
          this.emitProgress(itemId, "awaiting_media", 100, "已保存视频号分享信息，等待补充音视频或字幕。");
          this.bus.emit({ type: "done", itemId, stage: "awaiting_media" });
          return;
        }
        if (resolved.subtitleSegments && resolved.subtitleSegments.length > 0) {
          this.store.replaceSegments(itemId, resolved.subtitleSegments);
          this.store.updateMetadata(itemId, { transcriptSource: "subtitle" });
          this.bus.emit({
            type: "segments_appended",
            itemId,
            totalSegments: resolved.subtitleSegments.length,
            newSegments: resolved.subtitleSegments,
          });

          if (resolved.presetTranslations) {
            for (const [lang, translatedSegs] of Object.entries(resolved.presetTranslations)) {
              if (!translatedSegs || translatedSegs.length === 0) continue;
              const targetLang = lang as TargetLanguage;
              const trId = this.store.upsertTranslationStart({
                itemId,
                targetLang,
                model: "官方自带字幕",
                totalBatches: 1,
              });
              const entries = alignPresetTranslationSegments(resolved.subtitleSegments, translatedSegs);
              this.store.saveTranslationBatch(trId, entries, 1);
              this.store.finishTranslation(trId, "ready");
            }
          }
        } else {
          requireTranscriptionEngine(settings);
          this.emitProgress(itemId, "downloading", 15, "正在获取音频文件...");
          const localAudioPath = await downloadAudioToLocal(
            item.platform,
            item.sourceUrl,
            resolved.audioUrl,
            workDir,
            settings.cookiesBrowser,
            signal
          );
          this.store.updateMetadata(itemId, { localAudioPath });

          if (signal.aborted) throw new Error("CANCELLED");

          this.emitProgress(
            itemId,
            "transcribing",
            22,
            options.maxMinutes && options.maxMinutes > 0
              ? `正在转写前 ${options.maxMinutes} 分钟音频（支持随时续转全集）...`
              : "正在使用语音引擎分段转写..."
          );

          let runningCount = 0;
          const asrResult = await transcribeAudioInChunks({
            sourceAudioPath: localAudioPath,
            workDir,
            settings,
            titleHint: resolved.title,
            durationSecHint: resolved.durationSec,
            maxMinutes: options.maxMinutes ?? 0,
            signal,
            onChunkDone: ({ chunkIndex, totalChunks, segments, endSec, totalDurationSec }) => {
              if (chunkIndex === 1)
                this.store.updateMetadata(itemId, {
                  durationSec: totalDurationSec,
                  transcriptSource:
                    settings.asrProvider === "local_whisper" ? "whisper_local" : "whisper_api",
                });
              const saved = this.store.saveMediaChunk(itemId, segments, endSec);
              runningCount += saved.length;
              const pct = Math.round(22 + (chunkIndex / Math.max(1, totalChunks)) * 52);
              this.emitProgress(
                itemId,
                "transcribing",
                pct,
                `已完成转写 ${chunkIndex}/${totalChunks} 段（共 ${runningCount} 条时间轴段落）`,
                false
              );
              if (saved.length > 0) {
                this.bus.emit({
                  type: "segments_appended",
                  itemId,
                  totalSegments: runningCount,
                  newSegments: saved,
                });
              }
            },
          });

          this.store.updateMetadata(itemId, {
            transcriptSource: asrResult.transcriptSource,
            sourceLanguage: asrResult.detectedLanguage,
            durationSec: asrResult.totalDurationSec || resolved.durationSec,
          });
        }
      }

      if (signal.aborted) throw new Error("CANCELLED");

      await this.runOptionalTasks(itemId, settings, options, signal);
    } catch (err) {
      const isCancelled = signal.aborted || (err instanceof Error && err.message === "CANCELLED");

      if (isCancelled) {
        if (this.tryPersistTerminalStage(itemId, "cancelled", "任务已由用户取消", null)) {
          this.bus.emit({ type: "done", itemId, stage: "cancelled" });
        }
        return;
      }

      const failure = importFailure(err, "PIPELINE_ERROR");
      const { code, message } = failure;
      if (err instanceof MediaResolveError && err.metadata) this.store.updateMetadata(itemId, err.metadata);
      if (this.tryPersistTerminalStage(itemId, "failed", message, failure)) {
        this.bus.emit({ type: "error", itemId, code, message });
        this.bus.emit({ type: "done", itemId, stage: "failed" });
      }
    }
  }

  private async createSummary(
    itemId: string,
    sourceRevision: number,
    options: Parameters<typeof generateStructuredSummary>[0]
  ): Promise<SummaryVersion> {
    const out = await generateStructuredSummary(options);
    options.signal?.throwIfAborted();
    const summary = this.store.createSummaryVersion({
      itemId,
      sourceRevision,
      sourceSegmentCount: options.segments.length,
      preset: options.preset,
      title: out.title,
      instruction: out.finalInstruction,
      content: out.content,
      model: out.model,
    });
    this.bus.emit({ type: "summary_created", itemId, summary });
    return summary;
  }

  async regenerateSummary(
    itemId: string,
    preset: SummaryPresetId,
    instruction: string,
    emitProgress = true
  ): Promise<SummaryVersion> {
    const item = this.store.getItemDetail(itemId);
    if (!item) throw new Error("条目不存在");
    if (item.segments.length === 0) {
      throw new LlmClientError("NO_TRANSCRIPT", "请等待逐字稿生成后再创建 AI 总结。");
    }

    if (this.isRunning(itemId)) throw new LlmClientError("BUSY", "这条笔记仍在处理中。");
    const ctrl = new AbortController();
    this.activeControllers.set(itemId, ctrl);
    try {
      if (emitProgress) {
        this.emitProgress(itemId, "summarizing", 10, "正在按需求重新提炼 AI 总结...");
      }
      const settings = this.store.getSettings();
      const created = await this.createSummary(itemId, item.transcriptRevision, {
        settings,
        durationSec: item.durationSec,
        segments: item.segments,
        signal: ctrl.signal,
        preset,
        instruction,
        onProgress: emitProgress
          ? (p, msg) => {
              this.emitProgress(itemId, "summarizing", Math.max(10, Math.min(95, p)), msg, false);
            }
          : undefined,
      });

      if (emitProgress) {
        this.emitProgress(itemId, "ready", 100, `已生成 v${created.versionNumber} 总结稿`);
        this.bus.emit({ type: "done", itemId, stage: "ready" });
      } else if (this.store.getItemDetail(itemId)?.stage === "ready") {
        this.store.updateProgress(itemId, 100, `已生成 v${created.versionNumber} 总结稿`);
      }
      return created;
    } catch (err) {
      if (emitProgress) {
        const msg = ctrl.signal.aborted
          ? "已取消总结，原有文稿和总结已保留。"
          : `文稿已保存，${modelFailure("总结", err)}。可在笔记中单独重试。`;
        if (!this.store.getItemDetail(itemId)) throw err;
        this.emitProgress(itemId, "ready", 100, msg);
        if (!ctrl.signal.aborted) {
          this.bus.emit({ type: "error", itemId, code: "SUMMARY_FAILED", message: msg });
        }
        this.bus.emit({ type: "done", itemId, stage: "ready" });
      }
      if (ctrl.signal.aborted) throw new LlmClientError("TASK_CANCELLED", "已取消总结。");
      throw err;
    } finally {
      this.activeControllers.delete(itemId);
    }
  }

  async generateTranslationSync(
    itemId: string,
    targetLang: TargetLanguage,
    externalSignal?: AbortSignal,
    settings = this.store.getSettings(),
    regenerate = false
  ): Promise<TranslationRecord> {
    settings = translationSettings(settings);
    const item = this.store.getItemDetail(itemId);
    if (!item) throw new Error("条目不存在");
    if (item.segments.length === 0) {
      throw new LlmClientError("NO_TRANSCRIPT", "请等待逐字稿生成后再创建翻译稿。");
    }

    externalSignal?.throwIfAborted();
    const prior = item.translations.find((t) => t.targetLang === targetLang);
    const reuse =
      prior && !regenerate ? this.store.reusableTranslations(prior, item.segments, settings.llmModel) : [];
    const covered = new Set(reuse.map((entry) => entry.seq));
    const pending = item.segments.filter((s) => !covered.has(s.seq));
    const totalBatches = Math.ceil(pending.length / getTranslationBatchSize(settings));
    const jobId = this.store.upsertTranslationStart({
      itemId,
      targetLang,
      model: settings.llmModel,
      totalBatches,
      reuse,
    });
    const key = `${itemId}:${targetLang}`;
    this.translationControllers.get(key)?.abort();
    const ctrl = new AbortController();
    const signal = externalSignal ? AbortSignal.any([externalSignal, ctrl.signal]) : ctrl.signal;
    this.translationControllers.set(key, ctrl);
    let completedBatches = 0;
    const report = (status: TranslationRecord["status"]) =>
      this.bus.emit({
        type: "translation_progress",
        itemId,
        translationId: prior?.id ?? jobId,
        jobId,
        targetLang,
        completedBatches,
        totalBatches,
        status,
      });

    try {
      report("running");
      if (pending.length) {
        await generateBatchedTranslation({
          settings,
          segments: pending,
          targetLang,
          signal,
          onPartial: (entries) => {
            signal.throwIfAborted();
            this.store.saveTranslationBatch(jobId, entries, completedBatches);
          },
          onBatchDone: ({ batchIndex, entries }) => {
            signal.throwIfAborted();
            completedBatches = batchIndex;
            if (this.store.saveTranslationBatch(jobId, entries, batchIndex)) report("running");
          },
        });
      }
      signal.throwIfAborted();
      if (!this.store.finishTranslation(jobId, "ready")) {
        throw new LlmClientError("TRANSLATION_STALE", "原文或翻译任务已更新，请按需补译。");
      }
      const updated = this.store.getItemDetail(itemId);
      const result = updated?.translations.find((t) => t.jobId === jobId);
      if (!result) throw new Error("翻译完成后读取记录失败");
      if (!externalSignal && prior?.status === "failed" && updated?.stage === "ready") {
        this.store.updateProgress(itemId, 100, "翻译稿已就绪");
      }
      report("ready");
      return result;
    } catch (err) {
      const msg = signal.aborted ? "已取消翻译，保留现有译文，可继续翻译。" : modelFailure("翻译", err);
      if (
        this.store.finishTranslation(jobId, "failed", msg) ||
        this.store.getItemDetail(itemId)?.translations.some((t) => t.jobId === jobId && t.status === "failed")
      ) {
        report("failed");
      }
      if (this.translationControllers.get(key) !== ctrl) {
        throw new LlmClientError("TASK_REPLACED", "已开始新的翻译任务。");
      }
      if (signal.aborted) throw new LlmClientError("TASK_CANCELLED", msg);
      throw err;
    } finally {
      if (this.translationControllers.get(key) === ctrl) {
        this.translationControllers.delete(key);
      }
    }
  }
}
