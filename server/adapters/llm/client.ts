import {
  formatTimestamp,
  SUMMARY_PRESET_REGISTRY,
  TARGET_LANGUAGE_REGISTRY,
  type AppSettings,
  type SummaryPresetId,
  type TargetLanguage,
  type TranscriptSegment,
  type TranslationEntry,
  type TranslationScript,
} from "../../../shared/domain";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export class LlmClientError extends Error {
  constructor(
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "LlmClientError";
  }
}

function classifyHttpError(status: number, body: string, provider: string): LlmClientError {
  const lower = body.toLowerCase();
  if (status === 401 || status === 403 || lower.includes("invalid_api_key")) {
    return new LlmClientError(
      "LLM_AUTH_ERROR",
      `${provider} 接口鉴权失败（HTTP ${status}），请检查 API Key 是否有效或未过期。`
    );
  }
  if (status === 429 || lower.includes("insufficient_quota") || lower.includes("credit_balance")) {
    return new LlmClientError(
      "LLM_QUOTA_ERROR",
      `${provider} 接口配额不足或触发限流（HTTP 429），可更换 API Key 或切回本地 Ollama 引擎。`
    );
  }
  return new LlmClientError("LLM_HTTP_ERROR", `${provider} 接口返回 HTTP ${status}：${body.slice(0, 220)}`);
}

export async function callLlm(
  settings: AppSettings,
  messages: ChatMessage[],
  options?: {
    temperature?: number;
    maxTokens?: number;
    signal?: AbortSignal;
    onCharsProgress?: (chars: number) => void;
  }
): Promise<{ text: string; model: string; truncated: boolean }> {
  const temperature = options?.temperature ?? 0.3;
  const maxTokens = options?.maxTokens ?? 4096;
  const model = settings.llmModel.trim();
  const base = settings.llmBaseUrl.trim().replace(/\/+$/, "");

  if (!model) {
    throw new LlmClientError("LLM_NO_MODEL", "未配置 LLM 模型名称，请在右上角「引擎设置」中选择模型。");
  }

  if (settings.llmProvider === "anthropic") {
    if (!settings.llmApiKey.trim()) {
      throw new LlmClientError("LLM_NO_KEY", "Anthropic 引擎需要填写 API Key。");
    }
    const systemText = messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const nonSystem = messages
      .filter((m) => m.role !== "system")
      .map((m) => ({ role: m.role, content: m.content }));

    const url = base.endsWith("/v1") ? `${base}/messages` : `${base}/v1/messages`;
    let res: Response;
    try {
      res = await fetch(url, {
        redirect: "error",
        method: "POST",
        headers: {
          "x-api-key": settings.llmApiKey.trim(),
          "anthropic-version": "2023-06-01",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          temperature,
          system: systemText || undefined,
          messages: nonSystem,
        }),
        signal: options?.signal,
      });
    } catch (err) {
      throw new LlmClientError("LLM_NETWORK_ERROR", `无法连接 Anthropic 端点（${base}）：${String(err)}`);
    }

    if (!res.ok) {
      throw classifyHttpError(res.status, await res.text(), "Anthropic");
    }

    const data = (await res.json()) as {
      stop_reason?: string;
      content?: Array<{ type?: string; text?: string }>;
    };
    const text = (data.content ?? [])
      .filter((c) => c.type === "text" && c.text)
      .map((c) => c.text)
      .join("\n")
      .trim();
    if (!text) throw new LlmClientError("LLM_EMPTY", "模型返回内容为空。");
    return { text, model, truncated: data.stop_reason === "max_tokens" };
  }

  const isOllama = settings.llmProvider === "ollama";
  if (isOllama) {
    const rootBase = base.replace(/\/v1(?:\/chat\/completions)?$/, "").replace(/\/+$/, "");
    let res: Response;
    try {
      res = await fetch(`${rootBase}/api/chat`, {
        redirect: "error",
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages,
          stream: true,
          options: {
            num_ctx: 16384,
            temperature,
            repeat_penalty: 1.12,
            num_predict: maxTokens,
          },
        }),
        signal: options?.signal,
      });
    } catch (err) {
      throw new LlmClientError(
        "LLM_NETWORK_ERROR",
        `本地 Ollama 连接失败，请确认 Ollama 已运行（127.0.0.1:11434）：${String(err)}`
      );
    }
    if (!res.ok) {
      throw classifyHttpError(res.status, await res.text(), "Ollama");
    }
    if (!res.body) {
      throw new LlmClientError("LLM_EMPTY", "Ollama 未返回响应流。");
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let fullText = "";
    let doneReason = "";
    let lastReportChars = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nlIdx = buffer.indexOf("\n");
      while (nlIdx >= 0) {
        const line = buffer.slice(0, nlIdx).trim();
        buffer = buffer.slice(nlIdx + 1);
        if (line) {
          try {
            const chunk = JSON.parse(line) as {
              message?: { content?: string };
              done?: boolean;
              done_reason?: string;
            };
            if (chunk.message?.content) {
              fullText += chunk.message.content;
              if (options?.onCharsProgress && fullText.length - lastReportChars >= 120) {
                lastReportChars = fullText.length;
                options.onCharsProgress(fullText.length);
              }
            }
            if (chunk.done) {
              doneReason = chunk.done_reason ?? "";
            }
          } catch {
            continue;
          }
        }
        nlIdx = buffer.indexOf("\n");
      }
    }

    const text = fullText.trim();
    if (!text) throw new LlmClientError("LLM_EMPTY", "模型返回内容为空。");
    return { text, model, truncated: doneReason === "length" };
  }

  if (!settings.llmApiKey.trim()) {
    throw new LlmClientError("LLM_NO_KEY", "云端 OpenAI 兼容引擎需要填写 API Key，或切换为本地 Ollama。");
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${settings.llmApiKey.trim()}`,
  };

  const payload = {
    model,
    messages,
    temperature,
    max_tokens: maxTokens,
  };

  const endpoint = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
  let res: Response;
  try {
    res = await fetch(endpoint, {
      redirect: "error",
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: options?.signal,
    });
  } catch (err) {
    throw new LlmClientError("LLM_NETWORK_ERROR", `模型接口连接失败，请检查网络或代理设置：${String(err)}`);
  }

  if (!res.ok) {
    throw classifyHttpError(res.status, await res.text(), "LLM");
  }

  const data = (await res.json()) as {
    choices?: Array<{ finish_reason?: string; message?: { content?: string } }>;
  };
  const choice = data.choices?.[0];
  const text = choice?.message?.content?.trim() ?? "";
  if (!text) throw new LlmClientError("LLM_EMPTY", "模型返回内容为空。");
  return { text, model, truncated: choice?.finish_reason === "length" };
}

async function callLlmWithContinuation(
  settings: AppSettings,
  messages: ChatMessage[],
  options?: {
    temperature?: number;
    maxTokens?: number;
    signal?: AbortSignal;
    maxContinuations?: number;
    onCharsProgress?: (chars: number) => void;
  }
): Promise<{ text: string; model: string }> {
  const maxContinuations = options?.maxContinuations ?? 2;
  const first = await callLlm(settings, messages, options);
  let combined = first.text;
  let truncated = first.truncated;

  for (let round = 0; round < maxContinuations && truncated; round++) {
    if (options?.signal?.aborted) break;
    const tailAnchor = combined.slice(-180);
    const baseLen = combined.length;
    const next = await callLlm(
      settings,
      [
        ...messages,
        { role: "assistant", content: combined },
        {
          role: "user",
          content: `你的上一条回复因输出长度上限中断，末尾停在：\n「${tailAnchor}」\n请紧接最后一个字继续补全剩余内容直到自然结束，不要重复任何已写过的内容。`,
        },
      ],
      {
        temperature: options?.temperature ?? 0.25,
        maxTokens: Math.min(options?.maxTokens ?? 4096, 2560),
        signal: options?.signal,
        onCharsProgress: options?.onCharsProgress ? (c) => options.onCharsProgress?.(baseLen + c) : undefined,
      }
    );
    const addition = next.text.trim();
    if (!addition) break;
    combined = `${combined}${addition.startsWith("\n") ? "" : "\n"}${addition}`;
    truncated = next.truncated;
  }

  return { text: combined, model: first.model };
}

export function buildSummaryTitle(preset: SummaryPresetId, instruction: string): string {
  if (preset !== "custom") {
    return SUMMARY_PRESET_REGISTRY[preset].label;
  }
  const clean = instruction.replace(/\s+/g, " ").trim();
  if (!clean) return "自定义总结";
  return clean.length <= 16 ? `定制 · ${clean}` : `定制 · ${clean.slice(0, 15)}…`;
}

function splitTranscriptIntoChunks(segments: TranscriptSegment[], maxCharsPerChunk: number): string[] {
  const chunks: string[] = [];
  let lines: string[] = [];
  let count = 0;

  for (const seg of segments) {
    const line = `[${formatTimestamp(seg.startMs)}] ${seg.text}`;
    if (count + line.length > maxCharsPerChunk && lines.length > 0) {
      chunks.push(lines.join("\n"));
      lines = [];
      count = 0;
    }
    lines.push(line);
    count += line.length + 1;
  }
  if (lines.length > 0) chunks.push(lines.join("\n"));
  return chunks;
}

function groundSummaryTimestamps(text: string, segments: TranscriptSegment[]) {
  const anchors = new Set(segments.map((seg) => `[${formatTimestamp(seg.startMs)}]`));
  const content = text
    .replace(/\[(?:\d+:)?\d{1,2}:\d{2}\](?!\()[ \t]*/g, (match) =>
      anchors.has(match.trimEnd()) ? match : ""
    )
    .replace(/^[ \t]*(?:[-*][ \t]*)?时间戳[：:][ \t]*(?:\n|$)/gm, "")
    .trim();
  if (!content) throw new LlmClientError("LLM_EMPTY", "模型没有返回有效的总结正文。");
  return content;
}

export async function generateStructuredSummary(options: {
  settings: AppSettings;
  durationSec: number | null;
  segments: TranscriptSegment[];
  preset: SummaryPresetId;
  instruction: string;
  signal?: AbortSignal;
  onProgress?: (percent: number, message: string) => void;
}): Promise<{ content: string; model: string; finalInstruction: string; title: string }> {
  const { settings, durationSec, segments, preset, signal, onProgress } = options;
  if (segments.length === 0) {
    throw new LlmClientError("NO_TRANSCRIPT", "当前条目尚未生成逐字稿，无法生成总结。");
  }

  const presetConfig = SUMMARY_PRESET_REGISTRY[preset];
  const customTrimmed = options.instruction.trim();
  const finalInstruction =
    preset === "custom"
      ? customTrimmed || SUMMARY_PRESET_REGISTRY["deep-notes"].defaultInstruction
      : customTrimmed
        ? `${presetConfig.defaultInstruction}\n\n用户补充要求：${customTrimmed}`
        : presetConfig.defaultInstruction;

  const isLocalSmall = settings.llmProvider === "ollama";
  const maxChunkChars = isLocalSmall ? 8000 : 14000;
  const chunks = splitTranscriptIntoChunks(segments, maxChunkChars);

  const duration = durationSec ? `总时长：${durationSec} 秒` : "";
  const attribution =
    "即使认出作品，也不要补充文稿没有提到的姓名、作品名或历史背景。身份不明就直接概括内容。原文有署名时，分清原作者、朗读者和引述者，用「身份：姓名」逐一对应。";

  const systemPrompt = [
    "你是严谨的音视频内容分析与笔记整理助手。",
    "所有结论必须严格基于提供的逐字稿内容，不得捏造未提及的事实或数据。",
    attribution,
    "保留原文中的数字、单位和专有名词。重复段落只概括一次。",
    "输出使用干净的简体中文 Markdown，结构清晰、句式简洁，杜绝空洞套话。",
    "回听时间戳只能逐字复制文稿中已有的方括号时间戳。不得估算时间点或编造时间范围。同一段的要点共用该段时间戳。",
  ].join("\n");

  if (chunks.length === 1) {
    onProgress?.(40, "正在提炼 AI 总结稿...");
    const shortPrompt =
      preset === "quick-brief" && segments.length === 1
        ? systemPrompt + "\n全文只有一段。用一两句概括明示的事实即可，无需凑足模板条数或添加延伸观点。"
        : systemPrompt;
    const result = await callLlmWithContinuation(
      settings,
      [
        { role: "system", content: shortPrompt },
        {
          role: "user",
          content: `${duration}\n\n【生成要求】\n${finalInstruction}\n\n【带时间戳逐字稿】\n${chunks[0]}`,
        },
      ],
      { temperature: 0, maxTokens: 5120, signal }
    );
    return {
      content: groundSummaryTimestamps(result.text, segments),
      model: result.model,
      finalInstruction,
      title: buildSummaryTitle(preset, customTrimmed),
    };
  }

  const customFocusHint = customTrimmed ? `\n重点关注方向：${customTrimmed}` : "";
  let sectionNotes: string[] = [];
  for (let i = 0; i < chunks.length; i++) {
    if (signal?.aborted) throw new Error("CANCELLED");
    const pct = Math.round(10 + ((i + 1) / (chunks.length + 2)) * 65);
    onProgress?.(pct, `正在分段提炼要点（${i + 1}/${chunks.length}）...`);

    const mapPrompt = [
      duration,
      `这是全文第 ${i + 1}/${chunks.length} 段逐字稿。请提炼不超过 7 条中文要点，每条以原文时间戳开头，保留文中明确的观点、数据和案例。不要加标题。${customFocusHint}`,
      "",
      chunks[i] ?? "",
    ].join("\n");

    const part = await callLlm(
      settings,
      [
        {
          role: "system",
          content: "只输出附原文时间戳的要点列表，总字数控制在 420 字以内，不编造事实。" + attribution,
        },
        { role: "user", content: mapPrompt },
      ],
      { temperature: 0.2, maxTokens: 760, signal }
    );
    sectionNotes.push(`【片段 ${i + 1}/${chunks.length}】\n${part.text}`);
  }

  while (sectionNotes.join("\n\n").length > (isLocalSmall ? 5800 : 16000) && sectionNotes.length > 3) {
    if (signal?.aborted) throw new Error("CANCELLED");
    onProgress?.(80, "内容较长，正在归并压缩阶段要点...");
    const compressed: string[] = [];
    for (let i = 0; i < sectionNotes.length; i += 3) {
      const group = sectionNotes.slice(i, i + 3).join("\n\n");
      const merged = await callLlm(
        settings,
        [
          {
            role: "system",
            content:
              "将要点合并去重为最多 9 条事实笔记（总字数不超过 600 字），保留原文时间戳和核心案例。" +
              attribution,
          },
          { role: "user", content: group },
        ],
        { temperature: 0.2, maxTokens: 900, signal }
      );
      compressed.push(merged.text);
    }
    sectionNotes = compressed;
  }

  onProgress?.(88, "正在整合并润色完整 AI 总结稿...");
  const reduceResult = await callLlmWithContinuation(
    settings,
    [
      { role: "system", content: systemPrompt },
      {
        role: "user",
        content: [
          duration,
          "",
          "【最终生成要求】",
          finalInstruction,
          "",
          "【结构纪律（务必遵守）】",
          "1. 必须将全部片段素材融合为「一份统一连贯的完整总结」，严禁按“第 1 段要点 / 第 2 段要点”逐段照抄或重复四小节模板。",
          "2. 时间线要点必须完整覆盖从节目开头到结尾的全程关键节点，收尾完整，不半途而废。",
          "",
          "【全集压缩素材】",
          sectionNotes.join("\n\n"),
        ].join("\n"),
      },
    ],
    {
      temperature: 0,
      maxTokens: isLocalSmall ? 4096 : 6144,
      signal,
      maxContinuations: 2,
      onCharsProgress: (chars) => {
        onProgress?.(92, `正在整合并润色完整 AI 总结稿（已生成 ${chars} 字）...`);
      },
    }
  );

  return {
    content: groundSummaryTimestamps(reduceResult.text, segments),
    model: reduceResult.model,
    finalInstruction,
    title: buildSummaryTitle(preset, customTrimmed),
  };
}

export function parseTranslationBatchOutput(
  rawText: string,
  batch: TranscriptSegment[]
): Map<number, string> {
  const result = new Map<number, string>();
  const jsonMatch = rawText.match(/\[[\s\S]*\]/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]) as Array<{ seq?: number; text?: string }>;
      for (const row of parsed) {
        if (typeof row.seq === "number" && typeof row.text === "string" && row.text.trim()) {
          result.set(row.seq, row.text.trim());
        }
      }
      if (result.size >= Math.ceil(batch.length * 0.6)) {
        return result;
      }
    } catch {
      result.clear();
    }
  }

  const lines = rawText
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  for (const line of lines) {
    const m = line.match(/^\[?(\d+)\]?[.:：\-\s]+(.+)$/);
    if (m?.[1] && m?.[2]) {
      const seq = Number(m[1]);
      if (batch.some((b) => b.seq === seq)) {
        result.set(seq, m[2].trim());
      }
    }
  }

  return result;
}

export function getTranslationBatchSize(settings: AppSettings): number {
  return settings.llmProvider === "ollama" ? 6 : 12;
}

const HAN_RE = /[\u4e00-\u9fff]/g;
const KANA_RE = /[\u3040-\u30ff]/g;
const LATIN_LETTER_RE = /[A-Za-z]/g;
const LONG_LATIN_RE = /[A-Za-z]{4,}/;
const TRANSLATION_MAX_ROUNDS = 3;

function countMatches(text: string, re: RegExp): number {
  return text.match(re)?.length ?? 0;
}

/** 短专名（API、OK）放过。整句写成另一种文字则拒绝。 */
export function translationTextAccepted(script: TranslationScript, text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const han = countMatches(trimmed, HAN_RE);
  const kana = countMatches(trimmed, KANA_RE);
  const latinLetters = countMatches(trimmed, LATIN_LETTER_RE);
  const latinHeavy = LONG_LATIN_RE.test(trimmed) || latinLetters >= 8;

  if (script === "zh") return !(han === 0 && latinHeavy);
  if (script === "ja") return !(kana === 0 && han === 0 && latinHeavy);
  return !(latinLetters === 0 && han >= 4);
}

function repeatedSentences(text: string): number {
  let previous = "";
  let count = 0;
  for (const sentence of text.split(/[。！？!?\n]+|\.(?!\d)/u)) {
    const current = sentence.trim().toLowerCase().replace(/\s+/g, " ");
    if (!current) continue;
    if (current === previous) count++;
    previous = current;
  }
  return count;
}

export function partitionTranslationBatch(
  script: TranslationScript,
  batch: TranscriptSegment[],
  parsed: Map<number, string>
): { accepted: Map<number, string>; rejected: TranscriptSegment[]; excessRepetition: boolean } {
  const accepted = new Map<number, string>();
  const rejected: TranscriptSegment[] = [];
  let excessRepetition = false;
  for (const seg of batch) {
    const text = parsed.get(seg.seq)?.trim();
    if (!text || !translationTextAccepted(script, text)) {
      rejected.push(seg);
    } else if (repeatedSentences(text) > repeatedSentences(seg.text)) {
      excessRepetition = true;
      rejected.push(seg);
    } else {
      accepted.set(seg.seq, text);
    }
  }
  return { accepted, rejected, excessRepetition };
}

/** 只收录已通过文字检查的条目，缺段不回填源文。 */
export function assembleAcceptedTranslations(
  batch: TranscriptSegment[],
  accepted: Map<number, string>
): TranslationEntry[] {
  const entries: TranslationEntry[] = [];
  for (const seg of batch) {
    const translatedText = accepted.get(seg.seq);
    if (!translatedText) continue;
    entries.push({
      seq: seg.seq,
      startMs: seg.startMs,
      endMs: seg.endMs,
      sourceText: seg.text,
      translatedText,
    });
  }
  return entries;
}

export function translationMaxTokens(batch: TranscriptSegment[]): number {
  const chars = batch.reduce((sum, seg) => sum + seg.text.length, 0);
  const estimate = Math.ceil(chars * 2) + 800;
  return Math.min(8192, Math.max(2400, estimate));
}

export function buildTranslationMessages(
  targetLang: TargetLanguage,
  batch: TranscriptSegment[],
  attempt = 0
): ChatMessage[] {
  const lang = TARGET_LANGUAGE_REGISTRY[targetLang];
  const retry =
    attempt > 0
      ? "只重做给出的条目。检查漏译、重复句和目标语言。翻译外语时不要沿用源文的语言。"
      : "";
  const system = [
    "你是逐条译审。",
    lang.outputRule,
    "保留数字、单位和人物关系。每句只译一次，原文有意重复的内容照原意保留。",
    '只输出一个 JSON 数组。每个元素是 {"seq":数字,"text":"结果"}。seq 与输入一一对应。不合并条目，不漏条目，不加说明。',
    retry,
  ]
    .filter(Boolean)
    .join("\n");
  const user = [
    `输出约束：${lang.outputRule}`,
    retry,
    "请严格输出 JSON 数组。",
    JSON.stringify(
      batch.map((s) => ({ seq: s.seq, text: s.text })),
      null,
      2
    ),
  ]
    .filter(Boolean)
    .join("\n");
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

export async function generateBatchedTranslation(options: {
  settings: AppSettings;
  segments: TranscriptSegment[];
  targetLang: TargetLanguage;
  signal?: AbortSignal;
  onPartial?: (entries: TranslationEntry[]) => void;
  onBatchDone: (info: { batchIndex: number; totalBatches: number; entries: TranslationEntry[] }) => void;
}): Promise<{ model: string }> {
  const { settings, segments, targetLang, signal, onBatchDone } = options;
  if (segments.length === 0) {
    throw new LlmClientError("NO_TRANSCRIPT", "当前条目尚无逐字稿，无法生成翻译稿。");
  }

  const batchSize = getTranslationBatchSize(settings);
  const batches: TranscriptSegment[][] = [];
  for (let i = 0; i < segments.length; i += batchSize) {
    batches.push(segments.slice(i, i + batchSize));
  }

  const langInfo = TARGET_LANGUAGE_REGISTRY[targetLang];
  let usedModel = settings.llmModel;

  for (let i = 0; i < batches.length; i++) {
    if (signal?.aborted) throw new Error("CANCELLED");
    const batch = batches[i] ?? [];
    let pending = batch;
    const accepted = new Map<number, string>();
    for (let round = 0; round < TRANSLATION_MAX_ROUNDS && pending.length > 0; round++) {
      if (signal?.aborted) throw new Error("CANCELLED");
      const res = await callLlm(settings, buildTranslationMessages(targetLang, pending, round), {
        temperature: 0.2,
        maxTokens: translationMaxTokens(pending),
        signal,
      });
      usedModel = res.model;
      const parsed = parseTranslationBatchOutput(res.text, pending);
      const roundResult = partitionTranslationBatch(langInfo.script, pending, parsed);
      for (const [seq, text] of roundResult.accepted) accepted.set(seq, text);
      if (roundResult.rejected.length && roundResult.accepted.size) {
        options.onPartial?.(assembleAcceptedTranslations(pending, roundResult.accepted));
      }
      if (roundResult.excessRepetition && round + 1 === TRANSLATION_MAX_ROUNDS) {
        throw new LlmClientError("TRANSLATION_REPETITION", "译文出现原文没有的重复句。");
      }
      pending = roundResult.rejected;
    }

    if (pending.length > 0) {
      const seqs = pending
        .map((s) => s.seq)
        .slice(0, 8)
        .join("、");
      throw new LlmClientError(
        "TRANSLATION_SCRIPT_MISMATCH",
        `有 ${pending.length} 条没能写成「${langInfo.shortLabel}」（序号 ${seqs}）。已停止写入，避免把原文当成译文。`
      );
    }

    onBatchDone({
      batchIndex: i + 1,
      totalBatches: batches.length,
      entries: assembleAcceptedTranslations(batch, accepted),
    });
  }

  return { model: usedModel };
}
