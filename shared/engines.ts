import type { AppSettings, PublicAppSettings, RuntimeCapabilities } from "./domain";

export const ENGINE_TASKS = ["asr", "llm", "translation"] as const;
export type EngineTask = (typeof ENGINE_TASKS)[number];

export function sameService(
  a: PublicAppSettings | AppSettings,
  b: PublicAppSettings | AppSettings,
  task: EngineTask
) {
  const clean = (v?: string) => v?.trim().replace(/\/+$/, "") ?? "";
  return (
    a[`${task}Provider`] === b[`${task}Provider`] && clean(a[`${task}BaseUrl`]) === clean(b[`${task}BaseUrl`])
  );
}

function independent(config: PublicAppSettings | AppSettings) {
  return !!config.translationProvider && config.translationProvider !== "inherit";
}

export function translationSettings(config: AppSettings): AppSettings {
  if (!config.translationProvider || config.translationProvider === "inherit") return config;
  return {
    ...config,
    llmProvider: config.translationProvider,
    llmBaseUrl: config.translationBaseUrl ?? "",
    llmApiKey: config.translationApiKey ?? "",
    llmModel: config.translationModel ?? "",
  };
}

export function translationView(config: PublicAppSettings): PublicAppSettings {
  if (!config.translationProvider || config.translationProvider === "inherit") return config;
  return {
    ...config,
    llmProvider: config.translationProvider,
    llmBaseUrl: config.translationBaseUrl ?? "",
    llmModel: config.translationModel ?? "",
    hasLlmApiKey: !!config.hasTranslationApiKey,
    llmApiKeyMasked: config.translationApiKeyMasked ?? "",
  };
}
export type EngineStatus = {
  state: "unknown" | "missing" | "configured" | "detected";
  label: string;
  hint: string;
  remote: boolean;
};

export function isLocalService(address: string) {
  try {
    const url = new URL(address);
    return (
      ["http:", "https:"].includes(url.protocol) &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

export function isOllamaCloud(model: string) {
  return /(?:^|[:._-])cloud(?:$|[:._-])/i.test(model);
}

export function connectionId(config: PublicAppSettings, task: EngineTask = "llm") {
  if (task === "asr")
    return JSON.stringify([
      task,
      config.asrProvider,
      config.asrBaseUrl,
      config.asrModel,
      config.whisperModelPath,
    ]);
  if (task === "translation" && independent(config)) {
    return JSON.stringify([
      task,
      config.translationProvider,
      config.translationBaseUrl,
      config.translationModel,
    ]);
  }
  return JSON.stringify([config.llmProvider, config.llmBaseUrl, config.llmModel]);
}

export function engineStatus(
  task: EngineTask,
  config: PublicAppSettings | null,
  capabilities: RuntimeCapabilities | null,
  verifiedConnection?: string
): EngineStatus {
  if (!config || !capabilities)
    return { state: "unknown", label: "待检测", hint: "请打开设置，重新检测引擎。", remote: false };
  const voice = task === "asr";
  const split = task === "translation" && independent(config);
  const verified = verifiedConnection === connectionId(config, task);
  const locked = config.credentials?.[task === "translation" && !split ? "llm" : task] === "locked";
  if (split) {
    config = translationView(config);
    capabilities = {
      ...capabilities,
      ollamaAvailable: !!capabilities.translationOllamaAvailable,
      ollamaModels: capabilities.translationOllamaModels ?? [],
    };
  }
  const localWhisper = voice && config.asrProvider === "local_whisper";
  const ollama = !voice && config.llmProvider === "ollama";
  const endpoint = voice ? config.asrBaseUrl : config.llmBaseUrl;
  const model = voice ? config.asrModel : config.llmModel;
  const cloudModel = ollama && isOllamaCloud(model);
  const remote = !localWhisper && (!isLocalService(endpoint) || cloudModel);
  const missing = (hint: string): EngineStatus => ({ state: "missing", label: "待设置", hint, remote });
  if (voice && (!capabilities.ffmpegAvailable || capabilities.ffprobeAvailable === false)) {
    return missing("转写前请安装 FFmpeg 和 ffprobe。");
  }
  if (localWhisper) {
    if (!capabilities.whisperCliAvailable) return missing("请安装 whisper.cpp，或配置转写服务。");
    if (
      !(capabilities.configuredWhisperFound ?? capabilities.whisperModels.includes(config.whisperModelPath))
    ) {
      return missing("请下载 Whisper 模型，或选择已有文件。");
    }
    return { state: "detected", label: "本机已检测", hint: "使用本机 Whisper。", remote };
  }
  if (!/^https?:\/\//i.test(endpoint.trim()) || !model.trim()) return missing("请填写服务地址和模型名称。");
  if (locked && !ollama) return missing("请到设置解锁系统中保存的 API Key。");
  if (cloudModel)
    return {
      state: "configured",
      label: "云模型",
      hint: "Ollama 云模型会将文稿和节目信息发送至云端，可能产生费用。",
      remote,
    };
  if (ollama && !remote) {
    if (verified) {
      return { state: "detected", label: "测试通过", hint: "已收到 " + model + " 的文字回复。", remote };
    }
    if (!capabilities.ollamaAvailable) return missing("请安装并启动 Ollama，或配置文字服务。");
    if (!capabilities.ollamaModels.includes(model)) return missing("未找到所选模型，请下载或改选已有模型。");
    return { state: "detected", label: "本机已检测", hint: "已找到本机模型 " + model + "。", remote };
  }
  if (!ollama && !(voice ? config.hasAsrApiKey : config.hasLlmApiKey))
    return missing("请填写该服务的 API Key。");
  const destination = remote
    ? (voice ? "音频片段和标题" : "文稿和节目信息") +
      "会发送至 " +
      endpoint.split("/")[2] +
      "，可能产生费用。"
    : "使用本机服务。";
  if (verified) return { state: "detected", label: "测试通过", hint: destination, remote };
  return { state: "configured", label: "已配置", hint: destination, remote };
}
