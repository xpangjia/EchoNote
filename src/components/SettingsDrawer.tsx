import {
  connectionId,
  ENGINE_TASKS,
  isLocalService,
  isOllamaCloud,
  sameService,
  translationSettings,
  translationView,
  type EngineTask,
} from "../../shared/engines";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowUpRight, Check, Copy, Loader2, RefreshCw, X } from "lucide-react";
import type {
  AppSettings,
  AsrProvider,
  LlmProviderType,
  ModelProbeResult,
  PublicAppSettings,
  RuntimeCapabilities,
} from "../../shared/domain";
import { changeCredential, saveSettings, testEngineSettings } from "../lib/api";

interface SettingsDrawerProps {
  open: boolean;
  onClose: () => void;
  settings: PublicAppSettings | null;
  capabilities: RuntimeCapabilities | null;
  onUpdated: (next: PublicAppSettings, verified: boolean, verifiedId?: string) => void;
  focusSection?: SettingsSection;
  onRefresh?: () => Promise<void>;
}

const SECTIONS = [
  ["llm", "文字模型"],
  ["translation", "翻译"],
  ["asr", "语音转写"],
  ["platform", "平台解析"],
] as const;

export type SettingsSection = (typeof SECTIONS)[number][0];

const PROTOCOL_DEFAULTS = {
  ollama: { label: "本地 Ollama", provider: "ollama", url: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b" },
  openai_compatible: {
    label: "OpenAI",
    provider: "openai_compatible",
    url: "https://api.openai.com/v1",
    model: "gpt-4.1-mini",
  },
  anthropic: { label: "Anthropic", provider: "anthropic", url: "https://api.anthropic.com/v1", model: "" },
} as const;

const PRESETS = [
  PROTOCOL_DEFAULTS.ollama,
  {
    label: "DeepSeek",
    provider: "openai_compatible",
    url: "https://api.deepseek.com/v1",
    model: "deepseek-flash",
  },
  PROTOCOL_DEFAULTS.openai_compatible,
  {
    label: "百炼",
    provider: "openai_compatible",
    url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen-plus",
  },
  PROTOCOL_DEFAULTS.anthropic,
] as const;

const field =
  "w-full min-w-0 rounded-xl px-3 h-10 text-[14px] bg-[var(--bg-surface-subtle)] text-[var(--text-primary)]";
const hint = "text-[13px] leading-relaxed text-[var(--text-secondary)]";
const action =
  "inline-flex items-center justify-center gap-1.5 text-[13px] font-medium text-[var(--accent)] cursor-pointer apple-press disabled:opacity-50";
const card = "space-y-2 p-3.5 rounded-2xl bg-[var(--accent-soft)] text-[13px] leading-relaxed";

function GuideLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-[var(--accent)] hover:underline">
      {children}
      <ArrowUpRight aria-hidden="true" className="inline size-3 align-baseline" />
    </a>
  );
}

function Command({ command }: { command: string }) {
  const [result, setResult] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setResult("已复制");
    } catch {
      setResult("请手动复制");
    }
  }

  return (
    <div className="flex items-center gap-2 justify-between rounded-lg px-2.5 py-2 bg-[var(--bg-surface)]">
      <code className="select-all text-xs break-all">{command}</code>
      <button type="button" onClick={copy} className={action + " shrink-0"} aria-live="polite">
        {result === "已复制" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        {result || "复制命令"}
      </button>
    </div>
  );
}

function InputField({
  label,
  value,
  onChange,
  placeholder,
  options,
  secret,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  options?: string[];
  secret?: boolean;
}) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-[13px] font-medium">
          {label}
        </label>
        {options && options.length > 0 && (
          <select
            className="min-w-0 max-w-1/2 pl-2 py-1 rounded-lg text-[12px] text-[var(--accent)] bg-[var(--accent-soft)]"
            aria-label={"选择已检测的" + label}
            onChange={(event) => onChange(event.target.value)}
            value=""
          >
            <option value="" disabled>
              选择已检测项 ({options.length})
            </option>
            {options.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        )}
      </div>
      <input
        id={id}
        className={field + " font-mono-num"}
        type={secret ? "password" : "text"}
        autoComplete={secret ? "new-password" : "off"}
        autoCapitalize="none"
        spellCheck={false}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
      />
    </div>
  );
}

function sameEndpoint(a: string, b: string) {
  return a.trim().replace(/\/+$/, "") === b.trim().replace(/\/+$/, "");
}

function initialDraft(s: PublicAppSettings): AppSettings {
  return {
    llmProvider: s.llmProvider,
    llmBaseUrl: s.llmBaseUrl,
    llmApiKey: "",
    llmModel: s.llmModel,
    translationProvider: s.translationProvider ?? "inherit",
    translationBaseUrl: s.translationBaseUrl ?? "",
    translationApiKey: "",
    translationModel: s.translationModel ?? "",
    asrProvider: s.asrProvider,
    asrBaseUrl: s.asrBaseUrl,
    asrApiKey: "",
    asrModel: s.asrModel,
    whisperModelPath: s.whisperModelPath,
    cookiesBrowser: s.cookiesBrowser,
  };
}

function toPatch(config: AppSettings) {
  const patch: Partial<AppSettings> = { ...config, whisperModelPath: config.whisperModelPath.trim() };
  // An omitted key keeps the saved credential only for the same endpoint and protocol.
  for (const task of ENGINE_TASKS) {
    const secret = `${task}ApiKey` as const;
    patch[secret] = config[secret]?.trim() || undefined;
    patch[`${task}BaseUrl`] = config[`${task}BaseUrl`]?.trim();
    patch[`${task}Model`] = config[`${task}Model`]?.trim();
  }
  return patch;
}

function sampleData(file: File): Promise<string> {
  if (file.size > 330000) throw new Error("文件过大，请选择 1–10 秒的 16 kHz 单声道 WAV。");
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("无法读取测试音频，请重新选择。"));
    reader.readAsDataURL(file);
  });
}

function OllamaGuide({
  models,
  available,
  model,
}: {
  models: string[] | undefined;
  available: boolean | undefined;
  model: string;
}) {
  if (!models) return <p className={hint}>此地址尚未检测。可读取服务模型列表，或手填模型名称再测试。</p>;
  if (available && models.includes(model)) {
    return (
      <p className={hint}>
        已在 Ollama 列表中找到该模型。可测试能否生成文字，或到{" "}
        <GuideLink href="https://ollama.com/library">模型库</GuideLink> 选择其他模型。
      </p>
    );
  }
  return (
    <div className={card}>
      <p className="font-semibold">{!available ? "未连接到本机 Ollama" : "未找到所填的文字模型"}</p>
      <p>
        {!available && (
          <>
            <GuideLink href="https://ollama.com/download">下载并打开 Ollama</GuideLink>
            。如已安装，请检查服务地址。
          </>
        )}
        {models.length > 0 && "可从上方已检测项选择，或下载新模型。"}
        在终端运行以下命令，可下载
        <GuideLink href="https://ollama.com/library/qwen2.5:7b">示例模型</GuideLink>。
      </p>
      <Command command="ollama pull qwen2.5:7b" />
      <p>
        完成后点「重新检测」，选择或填写 <code>qwen2.5:7b</code>。
      </p>
    </div>
  );
}

function VoiceGuide({
  caps,
  local,
  path,
  savedPath,
}: {
  caps: RuntimeCapabilities | null;
  savedPath: string;
  local: boolean;
  path: string;
}) {
  if (!caps) return <p className={hint}>暂未取得本机工具状态，请重新检测。</p>;
  const missing = [
    ...(local && !caps.whisperCliAvailable ? ["whisper-cli"] : []),
    ...(!caps.ffmpegAvailable ? ["FFmpeg"] : []),
    ...(caps.ffprobeAvailable === false ? ["ffprobe"] : []),
  ];
  const found = path.trim() === savedPath && caps.configuredWhisperFound;
  const needsFile = local && !found && !caps.whisperModels.includes(path.trim());
  const needWhisper = missing.includes("whisper-cli");
  const needFFmpeg = !caps.ffmpegAvailable || caps.ffprobeAvailable === false;
  if (!missing.length && !needsFile) {
    return (
      <p className={hint}>
        {local ? "已检测到转写工具和所选模型文件。" : "已检测到本机音频处理工具 FFmpeg。"}
      </p>
    );
  }
  return (
    <div className={card}>
      {missing.length > 0 && (
        <>
          <p className="font-semibold">未检测到 {missing.join("、")}</p>
          <p>
            {needWhisper && (
              <>
                <GuideLink href="https://github.com/ggml-org/whisper.cpp#quick-start">
                  安装 whisper.cpp
                </GuideLink>
                ，确保可运行 whisper-cli。
              </>
            )}
            {needFFmpeg && (
              <>
                <GuideLink href="https://ffmpeg.org/download.html">安装 FFmpeg</GuideLink>（含 ffprobe）。
              </>
            )}
            在 macOS 上可使用 Homebrew。
          </p>
          <Command
            command={`brew install${needWhisper ? " whisper.cpp" : ""}${needFFmpeg ? " ffmpeg" : ""}`}
          />
        </>
      )}
      {needsFile && (
        <div>
          <p className="font-semibold">
            {path.trim() === savedPath ? "未检测到模型文件" : "手填路径将在保存后检测"}
          </p>
          <p>
            可选择已有模型，或下载多语言版{" "}
            <GuideLink href="https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-small.bin">
              ggml-small.bin
            </GuideLink>
            ， 放到 <code>~/models/</code> 后重新检测。其他目录请手填完整路径。
          </p>
        </div>
      )}
    </div>
  );
}

function Editor({
  settings,
  capabilities,
  focusSection,
  onRefresh,
  onUpdated,
  onClose,
}: SettingsDrawerProps & {
  settings: PublicAppSettings;
}) {
  const [section, setSection] = useState<SettingsSection>(focusSection ?? "llm");
  const [connections, setConnections] = useState(() => initialDraft(settings));
  const [models, setModels] = useState<ModelProbeResult["models"]>();
  const [sample, setSample] = useState<File>();
  const [verifiedTask, setVerifiedTask] = useState<EngineTask>();
  const split = section === "translation" && connections.translationProvider !== "inherit";
  const draft = split ? translationSettings(connections) : connections;
  const savedText = split ? translationView(settings) : settings;
  const voice = section === "asr";
  const task: EngineTask = voice ? "asr" : split ? "translation" : "llm";
  const mode = settings.credentials?.[task] ?? "none";
  const hasSystemKey = mode === "system" || mode === "locked";
  const originalSplit = settings.translationProvider && settings.translationProvider !== "inherit";
  const hasSavedText = split ? settings.hasTranslationApiKey : settings.hasLlmApiKey;
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);
  const testId = useRef(0);
  const testNotice = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (test) testNotice.current?.scrollIntoView({ block: "nearest" });
  }, [test]);
  const ollama = draft.llmProvider === "ollama";
  const localVoice = draft.asrProvider === "local_whisper";
  const keepTextKey = sameService(settings, connections, split ? "translation" : "llm") && hasSavedText;
  const keepVoiceKey = sameService(settings, connections, "asr") && settings.hasAsrApiKey;
  const scannedUrl =
    savedText.llmProvider === "ollama" && isLocalService(savedText.llmBaseUrl)
      ? savedText.llmBaseUrl
      : PROTOCOL_DEFAULTS.ollama.url;
  const scannedSeparately = split && settings.translationProvider === "ollama";
  const detected =
    sameEndpoint(scannedUrl, draft.llmBaseUrl) && isLocalService(draft.llmBaseUrl)
      ? scannedSeparately
        ? capabilities?.translationOllamaModels
        : capabilities?.ollamaModels
      : undefined;
  const canList = voice
    ? !localVoice && !!draft.asrBaseUrl.trim() && (keepVoiceKey || !!draft.asrApiKey.trim())
    : !!draft.llmBaseUrl.trim() && (ollama || keepTextKey || !!draft.llmApiKey.trim());
  const canTest = voice
    ? sample && (localVoice ? draft.whisperModelPath.trim() : canList && draft.asrModel.trim())
    : canList && draft.llmModel.trim();
  const limit = models?.find((m) => m.id === draft.llmModel)?.context;
  const busy = saving || refreshing || testing;

  function resetProbe() {
    setTest(null);
    setVerifiedTask(undefined);
    testId.current++;
    setFeedback("");
    setError("");
  }

  function editText(
    patch: Partial<Pick<AppSettings, "llmProvider" | "llmBaseUrl" | "llmApiKey" | "llmModel">>
  ) {
    if (!split) return edit(patch);
    edit({
      translationProvider: patch.llmProvider ?? draft.llmProvider,
      translationBaseUrl: patch.llmBaseUrl ?? draft.llmBaseUrl,
      translationApiKey: patch.llmApiKey ?? draft.llmApiKey,
      translationModel: patch.llmModel ?? draft.llmModel,
    });
  }

  function edit(patch: Partial<AppSettings>) {
    const next = { ...connections, ...patch };
    for (const id of ENGINE_TASKS) {
      if (!sameService(connections, next, id)) {
        next[`${id}ApiKey`] = "";
        setModels(undefined);
      }
      if (next[`${id}ApiKey`] !== connections[`${id}ApiKey`]) setModels(undefined);
    }
    setConnections(next);
    resetProbe();
  }

  async function handleCredential(operation: "remember" | "unlock" | "forget") {
    if (operation === "forget" && !window.confirm("立即移除已保存连接的密钥？取消设置也不会恢复密钥。"))
      return;
    setSaving(true);
    resetProbe();
    setModels(undefined);
    try {
      const res = await changeCredential(task, operation);
      onUpdated(res.settings, false);
      setFeedback(
        operation === "forget" ? "已移除密钥" : operation === "unlock" ? "本次会话已解锁" : "已转到系统密钥库"
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "系统凭据操作失败");
    } finally {
      setSaving(false);
    }
  }

  async function handleSave() {
    setSaving(true);
    setError("");
    try {
      const res = await saveSettings(toPatch(connections));
      onUpdated(res.settings, !!verifiedTask, verifiedTask && connectionId(res.settings, verifiedTask));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败，请重试");
    } finally {
      setSaving(false);
    }
  }

  async function handleTest(list = false) {
    if (busy || section === "platform") return;
    resetProbe();
    const id = testId.current;
    setTesting(true);
    try {
      const audio = !list && voice && sample ? await sampleData(sample) : undefined;
      if (id !== testId.current) return;
      const patch = toPatch(connections);
      for (const id of ENGINE_TASKS) {
        if (id === task) continue;
        delete patch[`${id}ApiKey`];
        delete patch[`${id}BaseUrl`];
        delete patch[`${id}Model`];
        if (id !== "translation" || section !== "translation") delete patch[`${id}Provider`];
      }
      delete patch.cookiesBrowser;
      if (!voice) delete patch.whisperModelPath;
      const res = await testEngineSettings(patch, section, list, audio);
      if (id !== testId.current) return;
      if (list) setModels(res.models);
      else if (res.ok) setVerifiedTask(section);
      const message = list
        ? "已取得 " + res.models?.length + " 个模型，可在模型名称处选择。"
        : voice
          ? "识别出 " +
            res.count +
            " 段。" +
            (res.timestamps ? "时间戳有效。" : "未返回有效分段时间戳，时间定位可能不准。")
          : section === "translation"
            ? "两条示例均按原段号返回了中文。"
            : "已收到 " + res.model + " 的文字回复（" + res.characters + " 字符）";
      setTest({
        ok: res.ok,
        message: res.ok ? message + " · " + res.latencyMs + " ms" : res.error || "连接失败",
      });
    } catch (err) {
      if (id === testId.current)
        setTest({ ok: false, message: err instanceof Error ? err.message : "测试失败" });
    } finally {
      setTesting(false);
    }
  }

  async function refresh() {
    setRefreshing(true);
    resetProbe();
    setModels(undefined);
    try {
      await onRefresh?.();
      setFeedback("本机检测已刷新");
    } catch {
      setError("检测失败，请检查 EchoNote 服务后重试");
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <>
      <div className="px-4 sm:px-6 pb-3 border-b border-[var(--border-hairline)]">
        <div
          role="group"
          aria-label="配置类别"
          className="flex gap-1 rounded-xl p-1 bg-[var(--bg-surface-subtle)]"
        >
          {SECTIONS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={section === id}
              className="flex-1 rounded-lg py-1.5 font-medium text-[13px] cursor-pointer text-[var(--text-secondary)] aria-pressed:text-[var(--text-primary)] aria-pressed:bg-[var(--bg-surface)] aria-pressed:shadow-sm"
              onClick={() => {
                if (section === id) return;
                resetProbe();
                setModels(undefined);
                setSample(undefined);
                setSection(id);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div
        key={section}
        className="flex-1 overflow-y-auto overscroll-contain p-4 sm:px-6 space-y-3 [overflow-wrap:anywhere]"
      >
        {(section === "llm" || section === "translation") && (
          <>
            {section === "translation" ? (
              <>
                <label className="flex items-center gap-2 text-[13px] font-medium">
                  <input
                    type="checkbox"
                    checked={split}
                    disabled={split && hasSystemKey}
                    onChange={(event) => {
                      const active = event.target.checked;
                      const restore = active && originalSplit;
                      edit({
                        translationProvider: active
                          ? restore
                            ? settings.translationProvider
                            : "ollama"
                          : "inherit",
                        translationBaseUrl: active
                          ? restore
                            ? settings.translationBaseUrl
                            : PROTOCOL_DEFAULTS.ollama.url
                          : "",
                        translationModel: active
                          ? restore
                            ? settings.translationModel
                            : PROTOCOL_DEFAULTS.ollama.model
                          : "",
                      });
                    }}
                  />
                  为翻译与精校单独配置模型
                </label>
                <p className={hint}>
                  {split
                    ? "独立连接单独授权，设置只影响翻译与精校。"
                    : "当前共用文字连接。下方修改也会影响总结。"}
                </p>
              </>
            ) : (
              <p className={hint}>
                {connections.translationProvider === "inherit"
                  ? "总结、翻译和精校共用文字连接。"
                  : "总结使用此连接，翻译与精校另有配置。"}
                只读文稿可以跳过。
              </p>
            )}
            <div className="flex flex-wrap gap-1">
              {PRESETS.map((p) => {
                const active = draft.llmProvider === p.provider && sameEndpoint(draft.llmBaseUrl, p.url);
                return (
                  <button
                    key={p.label}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      if (!active)
                        editText({
                          llmProvider: p.provider,
                          llmBaseUrl: p.url,
                          llmModel:
                            (!split || originalSplit) &&
                            savedText.llmProvider === p.provider &&
                            sameEndpoint(savedText.llmBaseUrl, p.url)
                              ? savedText.llmModel
                              : p.model,
                        });
                    }}
                    className="px-1.5 sm:px-2 py-1.5 rounded-full text-[12px] font-medium apple-press cursor-pointer border border-transparent bg-[var(--bg-surface-subtle)] aria-pressed:bg-[var(--accent-soft)] aria-pressed:text-[var(--accent)] aria-pressed:border-[var(--accent)]"
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
            <label className="block text-[13px] font-medium">
              协议类型
              <select
                value={draft.llmProvider}
                onChange={(event) => {
                  const llmProvider = event.target.value as LlmProviderType;
                  const preset = PROTOCOL_DEFAULTS[llmProvider];
                  editText({ llmProvider, llmBaseUrl: preset.url, llmModel: preset.model });
                }}
                className={field + " mt-1.5"}
              >
                <option value="ollama">Ollama</option>
                <option value="openai_compatible">OpenAI 兼容接口</option>
                <option value="anthropic">Anthropic Messages API</option>
              </select>
            </label>
            <InputField
              label="文字服务地址"
              value={draft.llmBaseUrl}
              onChange={(llmBaseUrl) => editText({ llmBaseUrl })}
            />
            <InputField
              label="文字模型名称"
              value={draft.llmModel}
              options={models?.map((m) => m.id) ?? (ollama ? detected : undefined)}
              onChange={(llmModel) => editText({ llmModel })}
              placeholder={ollama ? "如 qwen2.5:7b" : "填写服务商提供的模型 ID"}
            />
            {ollama ? (
              <OllamaGuide
                models={models?.map((m) => m.id) ?? detected}
                available={
                  models
                    ? true
                    : scannedSeparately
                      ? capabilities?.translationOllamaAvailable
                      : capabilities?.ollamaAvailable
                }
                model={draft.llmModel}
              />
            ) : (
              <InputField
                secret
                label="文字服务 API Key"
                value={draft.llmApiKey}
                placeholder={keepTextKey ? `已存 ${savedText.llmApiKeyMasked}，留空保留` : "填写该服务的密钥"}
                onChange={(llmApiKey) => editText({ llmApiKey })}
              />
            )}
            {hasSavedText && !keepTextKey && !hasSystemKey && (
              <p className={hint}>服务已更换。保存后会清除旧文字服务的密钥。</p>
            )}
            <p className={hint}>
              {ollama && isLocalService(draft.llmBaseUrl) && !isOllamaCloud(draft.llmModel)
                ? "生成时会将文稿交给本机 Ollama。若选择云模型，内容会转至云端。"
                : ollama && isOllamaCloud(draft.llmModel)
                  ? "此模型由 Ollama 云端处理，文稿会发往云端。"
                  : "生成时会将文稿、节目资料和指令发送给所填服务。"}
              {section === "translation" ? "测试只发送两条英文示例。" : "测试只发送一句示例。"}云端可能收费。
            </p>
          </>
        )}

        {section === "asr" && (
          <>
            <p className={hint}>没有可用字幕时，使用语音识别把音频转成文稿。已有字幕无需转写。</p>
            <label className="block text-[13px] font-medium">
              语音转写引擎
              <select
                value={draft.asrProvider}
                onChange={(e) => edit({ asrProvider: e.target.value as AsrProvider })}
                className={field + " mt-1.5"}
              >
                <option value="local_whisper">本机 Whisper</option>
                <option value="openai_compatible">OpenAI 兼容转写 API</option>
              </select>
            </label>
            {localVoice ? (
              <InputField
                label="本机 ggml 模型路径"
                value={draft.whisperModelPath}
                placeholder="填入 .bin 文件的绝对路径"
                options={capabilities?.whisperModels}
                onChange={(whisperModelPath) => edit({ whisperModelPath })}
              />
            ) : (
              <>
                <InputField
                  label="语音服务地址"
                  value={draft.asrBaseUrl}
                  onChange={(asrBaseUrl) => edit({ asrBaseUrl })}
                  placeholder="https://api.openai.com/v1"
                />
                <InputField
                  label="转写模型名称"
                  value={draft.asrModel}
                  options={models?.map((m) => m.id)}
                  onChange={(asrModel) => edit({ asrModel })}
                  placeholder="如 whisper-1"
                />
                <InputField
                  secret
                  label="语音服务 API Key"
                  value={draft.asrApiKey}
                  onChange={(asrApiKey) => edit({ asrApiKey })}
                  placeholder={
                    keepVoiceKey ? `已存 ${settings.asrApiKeyMasked}，留空保留` : "填写该服务的密钥"
                  }
                />
                <p className={hint}>
                  请确认服务支持 /audio/transcriptions。转写时会发送音频片段和含标题的提示词，可能产生费用。
                </p>
              </>
            )}
            {settings.hasAsrApiKey && !keepVoiceKey && !hasSystemKey && (
              <p className={hint}>服务已更换。保存后会清除旧语音服务的密钥。</p>
            )}
            <VoiceGuide
              local={localVoice}
              caps={capabilities}
              path={draft.whisperModelPath}
              savedPath={settings.whisperModelPath}
            />
          </>
        )}

        {section !== "platform" && (
          <>
            {mode !== "none" && (
              <div className={card}>
                <p>
                  {
                    {
                      legacy: "旧版密钥仍以明文保存在本机数据库。可转到系统密钥库，或移除后重新输入。",
                      session: "已保存的密钥仅在本次服务运行期间有效。可存入系统密钥库，重启后手动解锁。",
                      locked: "请解锁系统密钥后再使用。更换服务或密钥前，请先移除。",
                      system: "系统密钥已解锁。更换服务或密钥前，请先移除。",
                    }[mode]
                  }
                </p>
                <p>以下操作立即生效，仅针对已保存连接 {settings[`${task}BaseUrl`]}。</p>
                <div className="flex gap-4">
                  {(mode === "legacy" || mode === "session") && (
                    <button
                      type="button"
                      className={action}
                      disabled={busy}
                      onClick={() => handleCredential("remember")}
                    >
                      存入系统密钥库
                    </button>
                  )}
                  {mode === "locked" && (
                    <button
                      type="button"
                      className={action}
                      disabled={busy}
                      onClick={() => handleCredential("unlock")}
                    >
                      解锁密钥
                    </button>
                  )}
                  <button
                    type="button"
                    className={action}
                    disabled={busy}
                    onClick={() => handleCredential("forget")}
                  >
                    移除密钥
                  </button>
                </div>
              </div>
            )}
            {voice && (
              <label className={"block " + hint}>
                选择 1–10 秒人声样本（16 kHz 单声道、16 位 PCM WAV）。
                {localVoice ? "仅本机处理。" : "点击测试会把样本发送至所填服务，可能收费。"}
                <input
                  type="file"
                  accept=".wav,audio/wav"
                  className="mt-1 block w-full file:mr-2 file:text-[var(--accent)]"
                  onChange={(e) => {
                    resetProbe();
                    setSample(e.target.files?.[0]);
                  }}
                />
              </label>
            )}
            {models && !voice && (
              <p className={hint}>
                {limit ? "服务声明上下文长度为 " + limit + " tokens。" : "此列表未提供所选模型的上下文长度。"}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => handleTest()}
                disabled={busy || !canTest}
                className={action + " rounded-xl px-4 py-2.5 bg-[var(--accent-soft)]"}
              >
                {testing && <Loader2 className="size-4 animate-spin" />}
                {testing
                  ? "正在测试…"
                  : voice
                    ? "测试语音转写"
                    : section === "translation"
                      ? "测试逐段翻译"
                      : "测试文字模型"}
              </button>
              {!(voice && localVoice) && (
                <button
                  type="button"
                  className={action}
                  disabled={busy || !canList}
                  onClick={() => handleTest(true)}
                >
                  读取服务模型列表
                </button>
              )}
            </div>
            {!canTest && !voice && (
              <p className={hint}>请先填写服务地址和模型名{!ollama && "，再填对应密钥"}。</p>
            )}
            {test && (
              <p
                ref={testNotice}
                role="status"
                className="text-[13px]"
                style={{ color: test.ok ? "var(--status-success)" : "var(--status-danger)" }}
              >
                {test.message}
              </p>
            )}
          </>
        )}
        {section === "platform" && (
          <>
            <p className={hint}>平台解析负责获取字幕或媒体。平台要求验证时，请在官方页面确认访问权限。</p>
            <div className={card}>
              <p>
                YouTube 和 B 站使用 yt-dlp。
                {capabilities
                  ? capabilities.ytDlpAvailable
                    ? "已检测到工具。"
                    : "未检测到工具。"
                  : "尚未检测。"}
              </p>
              <p>本版本暂未开放抖音和微博链接解析。可以导入有权使用的字幕或音视频文件。</p>
            </div>
            <label className="block text-[13px] font-medium">
              浏览器登录态
              <select
                className={field + " mt-1.5"}
                value={draft.cookiesBrowser}
                onChange={(e) => edit({ cookiesBrowser: e.target.value })}
              >
                <option value="">不使用浏览器 Cookie（默认）</option>
                <option value="chrome">Google Chrome</option>
                <option value="safari">Safari</option>
                <option value="edge">Microsoft Edge</option>
                <option value="firefox">Firefox</option>
              </select>
            </label>
            <p className={hint}>
              授权后，yt-dlp 可在导入时读取所选浏览器的
              Cookie。只在有权处理相关内容时启用，完成后可关闭。此选项仅供 YouTube 和 B
              站的下载工具使用，工具可读取浏览器的 Cookie 库。
            </p>
          </>
        )}
      </div>

      <div className="p-4 sm:px-6 border-t border-[var(--border-hairline)] space-y-2">
        {(error || feedback) && (
          <p role="status" className={hint} style={error ? { color: "var(--status-danger)" } : undefined}>
            {error || feedback}
          </p>
        )}
        <div className="flex items-center justify-end gap-2">
          {onRefresh && (
            <button type="button" className={action + " mr-auto"} onClick={refresh} disabled={busy}>
              <RefreshCw className={"size-3.5 " + (refreshing ? "animate-spin" : "")} />
              {refreshing ? "检测中…" : "重新检测"}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="px-3 h-10 rounded-xl text-[13px] cursor-pointer bg-[var(--bg-surface-subtle)]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={busy}
            className="px-4 h-10 rounded-xl text-[13px] font-medium text-white apple-press cursor-pointer bg-[var(--accent)] disabled:opacity-50"
          >
            {saving ? "保存中…" : "保存配置"}
          </button>
        </div>
      </div>
    </>
  );
}

function Drawer(props: SettingsDrawerProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  useEffect(() => {
    const node = ref.current!;
    node.showModal();
    return () => node.close();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby="engine-heading"
      onCancel={(event) => {
        event.preventDefault();
        props.onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
      className="fixed inset-0 m-0 h-dvh w-screen max-w-none max-h-none bg-transparent text-[var(--text-primary)] backdrop:bg-black/30 backdrop:backdrop-blur-[2px]"
    >
      <motion.div
        initial={{ x: "100%" }}
        animate={{ x: 0 }}
        exit={{ x: "100%" }}
        transition={{ type: "spring", bounce: 0, duration: 0.28 }}
        className="ml-auto w-full max-w-[452px] h-full flex flex-col apple-floating"
      >
        <div className="px-4 pt-4 sm:px-6 sm:pt-5 pb-3 flex items-start justify-between gap-2">
          <div>
            <h2 id="engine-heading" className="font-display font-semibold text-[18px] tracking-tight">
              引擎与抓取设置
            </h2>
            <p className={hint}>
              新密钥默认在服务退出时清除。如需长期使用，保存配置后可回到这里存入系统密钥库。
            </p>
          </div>
          <button
            type="button"
            onClick={props.onClose}
            aria-label="关闭设置"
            className="size-8 shrink-0 rounded-full grid place-items-center cursor-pointer bg-[var(--bg-surface-subtle)]"
          >
            <X className="size-4" />
          </button>
        </div>
        {props.settings ? (
          <Editor {...props} settings={props.settings} />
        ) : (
          <div className="px-6 py-4 space-y-3">
            <p className={hint} role="status">
              {loadFailed
                ? "未能取得设置，请确认 EchoNote 服务已启动。"
                : "正在等候本机服务返回设置。如果一直未出现，请重新检测。"}
            </p>
            {props.onRefresh && (
              <button
                type="button"
                className={action}
                onClick={() => {
                  setLoadFailed(false);
                  void props.onRefresh?.().catch(() => setLoadFailed(true));
                }}
              >
                重新检测
              </button>
            )}
          </div>
        )}
      </motion.div>
    </dialog>
  );
}

export function SettingsDrawer(props: SettingsDrawerProps) {
  return <AnimatePresence>{props.open && <Drawer {...props} />}</AnimatePresence>;
}
