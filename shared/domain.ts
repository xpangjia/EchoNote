export const PLATFORMS = ["xiaoyuzhou", "youtube", "bilibili", "wechat", "douyin", "weibo"] as const;
export type Platform = (typeof PLATFORMS)[number];

export type ItemSource = Platform | "local" | "local_media";

export interface PlatformMeta {
  id: ItemSource;
  label: string;
  shortLabel: string;
  accentColor: string;
  placeholderExample: string;
}

export const PLATFORM_REGISTRY: Record<ItemSource, PlatformMeta> = {
  local_media: {
    id: "local_media",
    label: "本地媒体",
    shortLabel: "本地媒体",
    accentColor: "#16826c",
    placeholderExample: "",
  },
  local: {
    id: "local",
    label: "本地字幕",
    shortLabel: "本地字幕",
    accentColor: "#16826c",
    placeholderExample: "",
  },
  xiaoyuzhou: {
    id: "xiaoyuzhou",
    label: "小宇宙",
    shortLabel: "小宇宙",
    accentColor: "#32A8FF",
    placeholderExample: "https://www.xiaoyuzhoufm.com/episode/...",
  },
  youtube: {
    id: "youtube",
    label: "YouTube",
    shortLabel: "YouTube",
    accentColor: "#FF3B30",
    placeholderExample: "https://www.youtube.com/watch?v=...",
  },
  bilibili: {
    id: "bilibili",
    label: "B站",
    shortLabel: "B站",
    accentColor: "#FB7299",
    placeholderExample: "https://www.bilibili.com/video/BV...",
  },
  wechat: {
    id: "wechat",
    label: "微信视频号",
    shortLabel: "视频号",
    accentColor: "#079966",
    placeholderExample: "https://weixin.qq.com/sph/...",
  },
  douyin: {
    id: "douyin",
    label: "抖音",
    shortLabel: "抖音",
    accentColor: "#1D1D1F",
    placeholderExample: "https://v.douyin.com/... 或整段分享口令",
  },
  weibo: {
    id: "weibo",
    label: "微博",
    shortLabel: "微博",
    accentColor: "#E6162D",
    placeholderExample: "https://weibo.com/uid/bid 或 http://t.cn/...",
  },
};

export const RESOLVER_STRATEGIES = [
  "local_subtitle",
  "xiaoyuzhou_next_data",
  "wechat_preview",
  "wechat_video",
  "douyin_app_xgorgon",
  "douyin_open_cli",
  "douyin_ytdlp",
  "weibo_visitor_subtitle",
  "weibo_visitor_ajax",
  "weibo_tv_component",
  "weibo_mobile_h5",
  "weibo_ytdlp",
  "youtube_ytdlp_sub",
  "youtube_ytdlp_audio",
  "bilibili_ytdlp_sub",
  "bilibili_ytdlp_audio",
] as const;
export type ResolverStrategyId = (typeof RESOLVER_STRATEGIES)[number];

export interface ResolverStrategyMeta {
  id: ResolverStrategyId;
  label: string;
  description: string;
}

export const RESOLVER_STRATEGY_REGISTRY: Record<ResolverStrategyId, ResolverStrategyMeta> = {
  wechat_preview: {
    id: "wechat_preview",
    label: "视频号分享页",
    description: "保留分享页信息。可在原笔记补充有权使用的文件或文稿。",
  },
  wechat_video: {
    id: "wechat_video",
    label: "视频号公开媒体",
    description: "从分享页提供的公开视频提取音轨",
  },
  local_subtitle: {
    id: "local_subtitle",
    label: "本地字幕",
    description: "使用你补充的 SRT 或 VTT 文件，保留原视频链接",
  },
  xiaoyuzhou_next_data: {
    id: "xiaoyuzhou_next_data",
    label: "小宇宙页面直解",
    description: "免登录提取单集 __NEXT_DATA__ 元数据与音频直链",
  },
  douyin_app_xgorgon: {
    id: "douyin_app_xgorgon",
    label: "抖音音轨 · 历史导入",
    description: "已保存的旧版笔记。此版本未开放对应的链接导入。",
  },
  douyin_open_cli: {
    id: "douyin_open_cli",
    label: "抖音文稿 · 历史导入",
    description: "已保存的旧版笔记。此版本未开放对应的链接导入。",
  },
  douyin_ytdlp: {
    id: "douyin_ytdlp",
    label: "抖音视频 · 历史导入",
    description: "已保存的旧版笔记。此版本未开放对应的链接导入。",
  },
  weibo_visitor_subtitle: {
    id: "weibo_visitor_subtitle",
    label: "微博字幕 · 历史导入",
    description: "已保存的旧版笔记。此版本未开放对应的链接导入。",
  },
  weibo_visitor_ajax: {
    id: "weibo_visitor_ajax",
    label: "微博音视频 · 历史导入",
    description: "已保存的旧版笔记。此版本未开放对应的链接导入。",
  },
  weibo_tv_component: {
    id: "weibo_tv_component",
    label: "微博视频 · 历史导入",
    description: "已保存的旧版笔记。此版本未开放对应的链接导入。",
  },
  weibo_mobile_h5: {
    id: "weibo_mobile_h5",
    label: "微博移动页 · 历史导入",
    description: "已保存的旧版笔记。此版本未开放对应的链接导入。",
  },
  weibo_ytdlp: {
    id: "weibo_ytdlp",
    label: "微博视频 · 历史导入",
    description: "已保存的旧版笔记。此版本未开放对应的链接导入。",
  },
  youtube_ytdlp_sub: {
    id: "youtube_ytdlp_sub",
    label: "yt-dlp 字幕直取",
    description: "优先提取 YouTube 现成字幕轨道，免音频转写",
  },
  youtube_ytdlp_audio: {
    id: "youtube_ytdlp_audio",
    label: "yt-dlp 音轨转写",
    description: "下载 YouTube 音轨并经语音引擎转写",
  },
  bilibili_ytdlp_sub: {
    id: "bilibili_ytdlp_sub",
    label: "yt-dlp B站字幕直取",
    description: "优先提取 B站现成字幕轨道",
  },
  bilibili_ytdlp_audio: {
    id: "bilibili_ytdlp_audio",
    label: "yt-dlp B站音轨转写",
    description: "下载 B站音轨并经语音引擎转写",
  },
};

export const JOB_STAGES = [
  "queued",
  "awaiting_media",
  "resolving",
  "downloading",
  "transcribing",
  "summarizing",
  "ready",
  "failed",
  "cancelled",
] as const;
export type JobStage = (typeof JOB_STAGES)[number];

export const ACTIVE_STAGES: ReadonlySet<JobStage> = new Set([
  "queued",
  "resolving",
  "downloading",
  "transcribing",
  "summarizing",
]);

export const ALLOWED_STAGE_TRANSITIONS: Record<JobStage, readonly JobStage[]> = {
  queued: ["resolving", "failed", "cancelled"],
  resolving: ["awaiting_media", "downloading", "transcribing", "summarizing", "ready", "failed", "cancelled"],
  awaiting_media: ["resolving"],
  downloading: ["transcribing", "failed", "cancelled"],
  transcribing: ["summarizing", "ready", "failed", "cancelled"],
  summarizing: ["ready", "failed", "cancelled"],
  ready: ["resolving", "transcribing", "summarizing"],
  failed: ["queued", "resolving", "downloading", "transcribing", "summarizing"],
  cancelled: ["queued", "resolving", "downloading", "transcribing", "summarizing"],
};

export class DomainStateError extends Error {
  constructor(
    public readonly from: JobStage,
    public readonly to: JobStage
  ) {
    super(`非法状态转移: ${from} -> ${to}`);
    this.name = "DomainStateError";
  }
}

export function assertStageTransition(from: JobStage, to: JobStage): void {
  if (from === to) return;
  const allowed = ALLOWED_STAGE_TRANSITIONS[from];
  if (!allowed.includes(to)) {
    throw new DomainStateError(from, to);
  }
}

export const SUMMARY_PRESETS = [
  "deep-notes",
  "action-list",
  "tech-breakdown",
  "quick-brief",
  "knowledge-card",
  "custom",
] as const;
export type SummaryPresetId = (typeof SUMMARY_PRESETS)[number];

export interface SummaryPresetConfig {
  id: SummaryPresetId;
  label: string;
  tagline: string;
  defaultInstruction: string;
}

export const SUMMARY_PRESET_REGISTRY: Record<SummaryPresetId, SummaryPresetConfig> = {
  "deep-notes": {
    id: "deep-notes",
    label: "深度纪要",
    tagline: "核心结论、章节脉络、关键观点与金句",
    defaultInstruction:
      "生成一份结构清晰的中文深度纪要：包含「核心结论（3-5条）」「按时间线推进的章节要点（每节带 [MM:SS] 时间戳）」「关键论点与案例」「值得摘录的原话金句」。信息准确，拒绝空话。",
  },
  "action-list": {
    id: "action-list",
    label: "行动清单",
    tagline: "可执行步骤、工具清单与避坑建议",
    defaultInstruction:
      "以实操落地为目标整理内容：包含「立即可执行的行动清单（分优先级）」「提到的工具/产品/方法清单」「需要注意的风险与误区」，关键依据附上 [MM:SS] 时间戳。",
  },
  "tech-breakdown": {
    id: "tech-breakdown",
    label: "技术与产品拆解",
    tagline: "产品逻辑、技术路线、生态格局与对比",
    defaultInstruction:
      "从产品经理与技术架构视角拆解：包含「核心趋势判断」「涉及的产品/模型/硬件横向对比表」「技术或商业机会与争议点」「待验证问题」，关键出处带 [MM:SS] 时间戳。",
  },
  "quick-brief": {
    id: "quick-brief",
    label: "一页速览",
    tagline: "3分钟读完：一句话主旨 + 5条精华",
    defaultInstruction:
      "用极度精炼的篇幅总结全文：首行用一句话概括主旨，接着列出不超过 5 条最高价值的洞察，每条控制在两句话内并附 [MM:SS] 时间戳，最后给出适合谁看/听的建议。",
  },
  "knowledge-card": {
    id: "knowledge-card",
    label: "知识卡片",
    tagline: "适合直接沉淀进 Obsidian / Notion",
    defaultInstruction:
      "生成适合导入个人知识库的结构化笔记：包含「主题标签」「核心命题」「概念词典（解释文中关键新词）」「框架提炼」「延伸思考问题」，并附 [MM:SS] 时间戳锚点。",
  },
  custom: {
    id: "custom",
    label: "自定义需求",
    tagline: "按你的具体关注点定向重写",
    defaultInstruction: "",
  },
};

export const TARGET_LANGUAGES = ["zh", "en", "ja", "zh-polish"] as const;
export type TargetLanguage = (typeof TARGET_LANGUAGES)[number];

export type TranslationScript = "zh" | "en" | "ja";

export interface TargetLanguageConfig {
  id: TargetLanguage;
  label: string;
  shortLabel: string;
  description: string;
  /** 发给模型的输出约束，翻译是否合格也按 script 判定。 */
  outputRule: string;
  script: TranslationScript;
}

export const TARGET_LANGUAGE_REGISTRY: Record<TargetLanguage, TargetLanguageConfig> = {
  zh: {
    id: "zh",
    label: "简体中文译文",
    shortLabel: "中文",
    description: "将外语内容译为自然流畅的简体中文，支持双语对照",
    outputRule:
      "每条 text 必须是流畅书面简体中文。源文不是中文时先译成简体中文。专有名词可保留原文。禁止输出整句英文。",
    script: "zh",
  },
  en: {
    id: "en",
    label: "English 英文译文",
    shortLabel: "English",
    description: "翻译为地道英文，适合跨语阅读、表达学习与双语对照",
    outputRule:
      "每条 text 必须是自然英文。源文不是英文时先译成英文。专有名词可保留原文。禁止把整句中文原样返回。",
    script: "en",
  },
  ja: {
    id: "ja",
    label: "日本語译文",
    shortLabel: "日本語",
    description: "翻译为自然书面日语，保留原时间戳双语对照",
    outputRule:
      "每条 text 必须是自然书面日语，要有假名。源文不是日语时先译成日语。专有名词可保留原文。禁止把整句英文或中文原样返回。",
    script: "ja",
  },
  "zh-polish": {
    id: "zh-polish",
    label: "中文精校润色稿",
    shortLabel: "精校中文",
    description: "保留原意，去除口水词与重复语病、补全标点与专业术语",
    outputRule:
      "每条 text 必须是流畅书面简体中文。源文不是中文时先译成简体中文，再做精校：修正识别错字，去掉口吃和语气词，补上标点，不删原意，不合并条目。专有名词可保留原文。禁止把英文句子原样或改写后返回。",
    script: "zh",
  },
};

export type TranscriptSource = "subtitle" | "whisper_local" | "whisper_api";
export type AsrProvider = "local_whisper" | "openai_compatible";
export type LlmProviderType = "ollama" | "openai_compatible" | "anthropic";

export interface ParsedSourceUrl {
  platform: Platform;
  normalizedUrl: string;
  rawInput: string;
  externalId: string | null;
}

export interface TranscriptSegment {
  seq: number;
  startMs: number;
  endMs: number;
  text: string;
}

export interface TranslationEntry {
  model?: string;
  seq: number;
  startMs: number;
  endMs: number;
  sourceText: string;
  translatedText: string;
}

export interface TranslationVersionInfo {
  id: string;
  model: string;
  sourceRevision: number | null;
  segmentCount: number;
  createdAt: string;
}

export interface TranslationRecord {
  jobId: string | null;
  publishedVersionId: string | null;
  history: TranslationVersionInfo[];
  sourceRevision: number | null;
  stale: boolean;
  id: string;
  itemId: string;
  targetLang: TargetLanguage;
  status: "running" | "ready" | "failed";
  model: string;
  completedBatches: number;
  totalBatches: number;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  entries: TranslationEntry[];
}

export interface SummaryVersion {
  sourceRevision: number | null;
  sourceSegmentCount: number | null;
  stale: boolean;
  id: string;
  itemId: string;
  versionNumber: number;
  preset: SummaryPresetId;
  title: string;
  instruction: string;
  content: string;
  model: string;
  createdAt: string;
}

export const LIBRARY_STATES = ["active", "pinned", "archived"] as const;
export type LibraryState = (typeof LIBRARY_STATES)[number];

export interface ArchiveFolder {
  id: string;
  name: string;
}

export interface MediaItemSummary {
  id: string;
  libraryState: LibraryState;
  folderId: string | null;
  platform: ItemSource;
  sourceUrl: string;
  externalId: string | null;
  title: string;
  author: string;
  coverUrl: string | null;
  durationSec: number | null;
  sourceLanguage: string | null;
  transcriptSource: TranscriptSource | null;
  resolverStrategy: ResolverStrategyId | null;
  stage: JobStage;
  progressPercent: number;
  progressMessage: string;
  errorCode: string | null;
  errorMessage: string | null;
  segmentCount: number;
  summaryCount: number;
  translationLangs: TargetLanguage[];
  hasAudio: boolean;
  createdAt: string;
  updatedAt: string;
}

export function isUserMedia(item: Pick<MediaItemSummary, "platform" | "resolverStrategy">) {
  return item.platform === "local_media" || (item.platform === "wechat" && item.resolverStrategy === "wechat_preview");
}

export function canRecoverWithSubtitles(item: MediaItemSummary): boolean {
  if (item.segmentCount !== 0 || item.hasAudio) return false;
  if (item.platform === "wechat") return item.stage === "awaiting_media";
  return (
    item.platform === "youtube" &&
    item.stage === "failed" &&
    (item.errorCode === "YOUTUBE_RATE_LIMITED" || item.errorCode === "YOUTUBE_VERIFICATION_REQUIRED")
  );
}

export interface ImportFailure {
  recordedAt: string;
  step: string;
  code: string;
  runtime: string;
  tools?: string | null;
}

export interface MediaItemDetail extends MediaItemSummary {
  transcriptRevision: number;
  attachmentMaxMinutes?: number;
  importFailures: ImportFailure[];
  audioUrl: string | null;
  localAudioPath: string | null;
  cachedAudioBytes?: number;
  localVideoBytes?: number;
  transcribedSec?: number | null;
  shownotesHtml: string | null;
  segments: TranscriptSegment[];
  translations: TranslationRecord[];
  summaries: SummaryVersion[];
}

export interface AppSettings {
  asrProvider: AsrProvider;
  whisperModelPath: string;
  asrBaseUrl: string;
  asrApiKey: string;
  asrModel: string;
  llmProvider: LlmProviderType;
  llmBaseUrl: string;
  llmApiKey: string;
  llmModel: string;
  translationProvider?: LlmProviderType | "inherit";
  translationBaseUrl?: string;
  translationApiKey?: string;
  translationModel?: string;
  cookiesBrowser: string;
}

export type CredentialMode = "none" | "session" | "legacy" | "locked" | "system";

export interface PublicAppSettings extends Omit<
  AppSettings,
  "asrApiKey" | "llmApiKey" | "translationApiKey"
> {
  revision?: string;
  credentials?: Record<"asr" | "llm" | "translation", CredentialMode>;
  hasTranslationApiKey?: boolean;
  translationApiKeyMasked?: string;
  hasAsrApiKey: boolean;
  asrApiKeyMasked: string;
  hasLlmApiKey: boolean;
  llmApiKeyMasked: string;
}

export interface ModelProbeResult {
  ok: boolean;
  model: string;
  latencyMs: number;
  error?: string;
  models?: { id: string; context?: number }[];
  count?: number;
  timestamps?: boolean;
  characters?: number;
}

export interface RuntimeCapabilities {
  whisperCliAvailable: boolean;
  ffmpegAvailable: boolean;
  ytDlpAvailable: boolean;
  douyinOpenCliAvailable: boolean;
  whisperModels: string[];
  configuredWhisperFound?: boolean;
  ffprobeAvailable?: boolean;
  translationOllamaAvailable?: boolean;
  translationOllamaModels?: string[];
  ollamaAvailable: boolean;
  ollamaModels: string[];
}

export type StreamEvent =
  | {
      type: "progress";
      itemId: string;
      stage: JobStage;
      percent: number;
      message: string;
    }
  | {
      type: "metadata";
      itemId: string;
      title: string;
      author: string;
      coverUrl: string | null;
      durationSec: number | null;
      resolverStrategy: ResolverStrategyId | null;
    }
  | {
      type: "segments_appended";
      itemId: string;
      totalSegments: number;
      newSegments: TranscriptSegment[];
    }
  | {
      type: "translation_progress";
      itemId: string;
      translationId: string;
      jobId?: string;
      targetLang: TargetLanguage;
      completedBatches: number;
      totalBatches: number;
      status: "running" | "ready" | "failed";
    }
  | {
      type: "summary_created";
      itemId: string;
      summary: SummaryVersion;
    }
  | {
      type: "error";
      itemId: string;
      code: string;
      message: string;
    }
  | {
      type: "done";
      itemId: string;
      stage: JobStage;
    };

export function formatTimestamp(ms: number): string {
  const safeSec = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(safeSec / 3600);
  const mins = Math.floor((safeSec % 3600) / 60);
  const secs = safeSec % 60;
  const mm = String(mins).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatDurationSec(sec: number | null | undefined): string {
  if (!sec || sec <= 0) return "--:--";
  return formatTimestamp(sec * 1000);
}

export function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return "****";
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
}
