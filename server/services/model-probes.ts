import type { AppSettings, ModelProbeResult } from "../../shared/domain";
import { translationSettings, type EngineTask } from "../../shared/engines";
import { shortSample, testAsrSample } from "../adapters/asr/transcriber";
import {
  buildTranslationMessages,
  callLlm,
  LlmClientError,
  parseTranslationBatchOutput,
  partitionTranslationBatch,
} from "../adapters/llm/client";

const examples = [
  { seq: 1, text: "The train is here.", startMs: 0, endMs: 1000 },
  { seq: 2, text: "Please open the door.", startMs: 1100, endMs: 2000 },
];

async function listModels(s: AppSettings, voice: boolean, signal: AbortSignal) {
  const key = voice ? s.asrApiKey : s.llmApiKey;
  const protocol = voice ? s.asrProvider : s.llmProvider;
  const headers = new Headers();
  let root = (voice ? s.asrBaseUrl : s.llmBaseUrl)
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/chat\/completions$/, "");
  if (protocol === "anthropic" || protocol === "ollama") {
    if (!root.endsWith("/v1")) root += "/v1";
  }
  if (protocol === "anthropic") {
    headers.set("x-api-key", key);
    headers.set("anthropic-version", "2023-06-01");
  } else if (protocol !== "ollama") {
    headers.set("Authorization", "Bearer " + key);
  }
  const res = await fetch(root + "/models", { signal, headers, redirect: "error" });
  if (!res.ok)
    throw new LlmClientError(
      res.status === 401 || res.status === 403 ? "LLM_AUTH_ERROR" : "LIST_UNAVAILABLE",
      ""
    );
  const json = (await res.json()) as { data?: Record<string, unknown>[] };
  if (!Array.isArray(json.data)) return [];
  return json.data.slice(0, 500).flatMap((m) => {
    if (!m || typeof m.id !== "string" || !m.id || m.id.length > 120 || (key && m.id.includes(key)))
      return [];
    const limit = m.context_length ?? m.context_window ?? m.max_context_length ?? m.max_input_tokens;
    return [
      {
        id: m.id,
        context: typeof limit === "number" && Number.isSafeInteger(limit) && limit > 0 ? limit : undefined,
      },
    ];
  });
}

// Exactly one explicit request to the selected connection. Never probe with notebook content.
export async function probeModel(
  settings: AppSettings,
  task: EngineTask,
  list: boolean,
  sample?: string
): Promise<ModelProbeResult> {
  const start = Date.now();
  const s = task === "translation" ? translationSettings(settings) : settings;
  const voice = task === "asr";
  const local = voice && s.asrProvider === "local_whisper";
  const model = local ? "Whisper" : voice ? s.asrModel : s.llmModel;
  const done = (result: Partial<ModelProbeResult>) => ({
    ok: true,
    model,
    latencyMs: Date.now() - start,
    ...result,
  });
  const fail = (error: string) => done({ ok: false, error });
  const signal = AbortSignal.timeout(list ? 12000 : 90000);
  try {
    if (!local) {
      if (!(voice ? s.asrBaseUrl : s.llmBaseUrl).trim()) return fail("请填写服务地址。");
      if ((voice || s.llmProvider !== "ollama") && !(voice ? s.asrApiKey : s.llmApiKey).trim())
        return fail("请先填写当前连接的 API Key，或解锁系统凭据。");
      if (!list && !model.trim()) return fail("请填写模型名称。");
    }
    if (list) {
      if (local) return fail("本机 Whisper 请使用重新检测。");
      const models = await listModels(s, voice, signal);
      if (!models.length) return fail("服务没有提供可选模型，请手动输入模型名。");
      return done({ models });
    }
    if (voice) {
      const audio = shortSample(sample ?? "");
      if (!audio) return fail("请选择 1–10 秒、16 kHz 单声道 16 位 PCM WAV 文件。");
      const result = await testAsrSample(s, audio, signal);
      if (!result.count) return fail("没有识别出文字，请换一段清晰的人声。");
      return done(result);
    }
    const translation = task === "translation";
    const result = await callLlm(
      s,
      translation
        ? buildTranslationMessages("zh", examples)
        : [{ role: "user", content: "请只回复两个字：就绪" }],
      { temperature: 0, maxTokens: translation ? 256 : 32, signal }
    );
    if (translation) {
      const parsed = parseTranslationBatchOutput(result.text, examples);
      const { accepted } = partitionTranslationBatch("zh", examples, parsed);
      const valid =
        parsed.size === examples.length &&
        accepted.size === examples.length &&
        [...accepted.values()].every((text) => /\p{Script=Han}/u.test(text));
      if (result.truncated || !valid)
        return fail("没有按 1、2 两个段号分别返回中文，请换用能遵循格式的模型。");
      return done({ count: accepted.size });
    }
    return done({ characters: Array.from(result.text).length });
  } catch (err) {
    if (signal.aborted) return fail("请求超时，请检查服务是否运行，或改用较小模型。");
    if (err instanceof LlmClientError) {
      if (err.code === "LLM_AUTH_ERROR") return fail("接口鉴权失败，请检查服务地址和 API Key。");
      if (err.code === "LLM_QUOTA_ERROR") return fail("服务限流或余额不足，请稍后再试或检查配额。");
      if (err.code === "LLM_EMPTY") return fail("模型没有返回正文，请检查模型名称或改用其他模型。");
    }
    if (list) return fail("未能读取模型列表，请核对地址或手动填写模型名。");
    if (local) return fail("本机识别失败，请检查 whisper-cli 和模型路径。");
    return fail("调用失败，请核对协议、服务地址、模型名称和凭据。");
  }
}
