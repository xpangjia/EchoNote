import { fileInput } from "../../services/local-media";
import { tmpdir } from "node:os";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { AppSettings, TranscriptSegment, TranscriptSource } from "../../../shared/domain";
import { detectLanguageFromText, mergeCompactSegments } from "../platforms/resolver";

const CHUNK_DURATION_SEC = 300;

const HALLUCINATION_PATTERNS = [
  /请不吝点赞.*订阅.*转发/,
  /感谢收看.*订阅/,
  /字幕由.*提供/,
  /^subtitles by/i,
  /^thanks for watching/i,
  /^amara\.org/i,
];

export interface RawWhisperUnit {
  startMs: number;
  endMs: number;
  text: string;
}

type RetryRange = { startMs: number; endMs: number };

export class RepetitiveTranscriptError extends Error {
  readonly code = "ASR_REPETITIVE_TRANSCRIPT";

  constructor(readonly retryRanges: RetryRange[] = []) {
    super("这段音频长时间只识别到重复的短句，已暂停转写。请确认音轨中有人声，或换用其他语音模型或字幕。");
  }
}

function denseLoops(units: RawWhisperUnit[], keys: string[]) {
  const minRepeats = 8;
  const maxIntervalMs = 2000;
  const ranges: RetryRange[] = [];
  let first = 0;
  let previousEnd = -1;
  for (const [i, unit] of units.entries()) {
    if (keys[i] !== keys[i - 1]) first = i;
    const count = i - first + 1;
    if (!keys[i] || count < minRepeats) continue;
    const startMs = units[first]!.startMs;
    if (unit.endMs - startMs > count * maxIntervalMs) continue;
    const last = ranges.at(-1);
    const variantsOnly =
      last &&
      first > previousEnd + 1 &&
      startMs - last.endMs <= (first - previousEnd) * maxIntervalMs &&
      keys.slice(previousEnd + 1, first).every((k) => k === keys[previousEnd] || k === keys[first]);
    if (last && (startMs <= last.endMs || variantsOnly)) last.endMs = Math.max(last.endMs, unit.endMs);
    else ranges.push({ startMs, endMs: unit.endMs });
    previousEnd = i;
  }
  return ranges;
}

export function cleanAndShiftWhisperUnits(units: RawWhisperUnit[], offsetMs: number): RawWhisperUnit[] {
  const voiced = units
    .map((u) => ({ ...u, text: u.text.replace(/\s+/g, " ").trim() }))
    .filter(({ text }) => text && !HALLUCINATION_PATTERNS.some((re) => re.test(text)));
  const key = (text: string) => text.toLowerCase().replace(/[\p{P}\s]/gu, "");
  const keys = voiced.map((u) => key(u.text));
  const loops = denseLoops(voiced, keys);
  if (loops.length) throw new RepetitiveTranscriptError(loops);
  const sparseWindowMs = Math.max(20_000, (keys[0]?.length ?? 0) * 1000);
  if (
    voiced.length >= 3 &&
    keys.every((text) => text === keys[0]) &&
    voiced.filter((u) => u.endMs - u.startMs >= sparseWindowMs).length >= 3
  ) {
    throw new RepetitiveTranscriptError();
  }

  const cleaned: RawWhisperUnit[] = [];
  for (const [i, u] of voiced.entries()) {
    const prev = voiced[i - 1];
    if (prev && u.text === prev.text && u.startMs - prev.endMs < 2000) {
      const duration = u.endMs - u.startMs;
      if (u.startMs < prev.endMs || duration <= 0 || (duration <= 1000 && keys[i]!.length >= 10)) continue;
    }
    cleaned.push({
      startMs: Math.max(0, Math.round(u.startMs + offsetMs)),
      endMs: Math.max(Math.round(u.startMs + offsetMs) + 300, Math.round(u.endMs + offsetMs)),
      text: u.text,
    });
  }
  return cleaned;
}

async function runProcess(
  cmd: string[],
  signal?: AbortSignal
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  signal?.throwIfAborted();
  const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
  const onAbort = () => {
    try {
      proc.kill();
    } catch {
      return;
    }
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  signal?.removeEventListener("abort", onAbort);
  return { exitCode, stdout, stderr };
}

export async function probeAudioDurationSec(audioPath: string, signal?: AbortSignal): Promise<number> {
  const res = await runProcess(
    [
      "ffprobe",
      ...fileInput,
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      audioPath,
    ],
    signal
  );
  const val = Number.parseFloat(res.stdout.trim());
  return Number.isFinite(val) && val > 0 ? Math.ceil(val) : 0;
}

async function extractAudioChunk(
  sourceAudioPath: string,
  startSec: number,
  durationSec: number,
  outPath: string,
  format: "wav" | "mp3",
  signal?: AbortSignal
): Promise<void> {
  const codecArgs =
    format === "wav"
      ? ["-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le"]
      : ["-ar", "16000", "-ac", "1", "-b:a", "32k", "-c:a", "libmp3lame"];

  const res = await runProcess(
    [
      "ffmpeg",
      ...fileInput,
      "-y",
      "-ss",
      String(startSec),
      "-t",
      String(durationSec),
      "-i",
      sourceAudioPath,
      ...codecArgs,
      "-loglevel",
      "error",
      outPath,
    ],
    signal
  );
  if (res.exitCode !== 0) {
    throw new Error("FFmpeg 未能读取音轨，请检查文件格式。");
  }
}

async function transcribeChunkLocalWhisper(
  wavPath: string,
  modelPath: string,
  outPrefix: string,
  promptHint: string,
  signal?: AbortSignal,
  timestamps?: (native: boolean) => void
): Promise<RawWhisperUnit[]> {
  if (!existsSync(modelPath)) {
    throw new Error(`未找到本地 Whisper 模型文件。请在右上角「引擎设置」中选择已有模型或切换云端转写引擎。`);
  }

  const res = await runProcess(
    [
      "whisper-cli",
      "-m",
      modelPath,
      "-f",
      wavPath,
      "-l",
      "auto",
      "-oj",
      "-of",
      outPrefix,
      "--prompt",
      promptHint,
    ],
    signal
  );

  if (res.exitCode !== 0) {
    throw new Error("本地 whisper-cli 转写失败，请检查模型文件与可用内存。");
  }

  const jsonPath = `${outPrefix}.json`;
  if (!existsSync(jsonPath)) {
    throw new Error("whisper-cli 未输出转写 JSON 文件。");
  }

  const parsed = JSON.parse(readFileSync(jsonPath, "utf-8")) as {
    transcription?: Array<{
      offsets?: { from?: number; to?: number };
      text?: string;
    }>;
  };

  timestamps?.(
    !!parsed.transcription?.every((t) => Number.isFinite(t.offsets?.from) && Number.isFinite(t.offsets?.to))
  );
  return (parsed.transcription ?? []).map((t) => ({
    startMs: t.offsets?.from ?? 0,
    endMs: t.offsets?.to ?? (t.offsets?.from ?? 0) + 1500,
    text: t.text ?? "",
  }));
}

async function transcribeChunkOpenAiApi(
  mp3Path: string,
  settings: AppSettings,
  promptHint: string,
  chunkDurationSec: number,
  signal?: AbortSignal,
  timestamps?: (native: boolean) => void
): Promise<RawWhisperUnit[]> {
  if (!settings.asrApiKey.trim()) {
    throw new Error(
      "已选择云端语音转写，但尚未填写 ASR API Key。请在右上角「引擎设置」填写或切回本地 Whisper。"
    );
  }

  const base = settings.asrBaseUrl.replace(/\/+$/, "");
  const form = new FormData();
  const fileBuf = await Bun.file(mp3Path).arrayBuffer();
  const wav = mp3Path.endsWith(".wav");
  form.append(
    "file",
    new File([fileBuf], wav ? "sample.wav" : "chunk.mp3", { type: wav ? "audio/wav" : "audio/mpeg" })
  );
  form.append("model", settings.asrModel || "gpt-4o-mini-transcribe");
  form.append("prompt", promptHint);
  if (settings.asrModel.includes("whisper-1")) {
    form.append("response_format", "verbose_json");
  } else {
    form.append("response_format", "json");
  }

  const res = await fetch(`${base}/audio/transcriptions`, {
    redirect: "error",
    method: "POST",
    headers: { Authorization: `Bearer ${settings.asrApiKey.trim()}` },
    body: form,
    signal,
  });

  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`语音服务请求失败（HTTP ${res.status}），请检查地址、授权和音频格式。`);
  }

  const data = (await res.json()) as {
    text?: string;
    segments?: Array<{ start?: number; end?: number; text?: string }>;
  };

  if (Array.isArray(data.segments) && data.segments.length > 0) {
    timestamps?.(data.segments.every((s) => Number.isFinite(s.start) && Number.isFinite(s.end)));
    return data.segments.map((s) => ({
      startMs: Math.round((s.start ?? 0) * 1000),
      endMs: Math.round((s.end ?? (s.start ?? 0) + 2) * 1000),
      text: s.text ?? "",
    }));
  }

  const plain = data.text?.trim() ?? "";
  if (!plain) return [];
  return [{ startMs: 0, endMs: chunkDurationSec * 1000, text: plain }];
}

// Only send the selected audio samples. Discard the original filename and WAV metadata.
export function shortSample(encoded: string): Buffer | undefined {
  const buf = Buffer.from(encoded, "base64");
  if (
    buf.length < 44 ||
    buf.length > 330000 ||
    buf.toString("ascii", 0, 4) !== "RIFF" ||
    buf.toString("ascii", 8, 16) !== "WAVEfmt " ||
    buf.readUInt32LE(16) !== 16 ||
    buf.readUInt16LE(20) !== 1 ||
    buf.readUInt16LE(22) !== 1 ||
    buf.readUInt32LE(24) !== 16000 ||
    buf.readUInt32LE(28) !== 32000 ||
    buf.readUInt16LE(32) !== 2 ||
    buf.readUInt16LE(34) !== 16
  )
    return;
  for (let i = 36; i + 8 <= buf.length;) {
    const size = buf.readUInt32LE(i + 4);
    if (buf.toString("ascii", i, i + 4) === "data") {
      if (size < 32000 || size > 320000 || size % 2 || i + size + 8 > buf.length) return;
      const clean = Buffer.concat([buf.subarray(0, 36), buf.subarray(i, i + size + 8)]);
      clean.writeUInt32LE(clean.length - 8, 4);
      return clean;
    }
    i += size + 8 + (size % 2);
  }
}

export async function testAsrSample(settings: AppSettings, sample: Buffer, signal: AbortSignal) {
  const dir = mkdtempSync(join(tmpdir(), "echonote-asr-"));
  const path = join(dir, "sample.wav");
  const seconds = (sample.length - 44) / 32000;
  let native = false;
  const report = (value: boolean) => {
    native = value;
  };
  try {
    await Bun.write(path, sample);
    const units =
      settings.asrProvider === "local_whisper"
        ? await transcribeChunkLocalWhisper(
            path,
            settings.whisperModelPath,
            join(dir, "probe"),
            "",
            signal,
            report
          )
        : await transcribeChunkOpenAiApi(path, settings, "", seconds, signal, report);
    const voiced = units.filter((u) => u.text.trim());
    const timestamps =
      native &&
      voiced.every(
        (u, i) =>
          u.startMs >= (voiced[i - 1]?.startMs ?? 0) && u.endMs > u.startMs && u.endMs <= seconds * 1000 + 100
      );
    return { count: voiced.length, timestamps: !!voiced.length && timestamps };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface TranscribeOptions {
  sourceAudioPath: string;
  workDir: string;
  settings: AppSettings;
  titleHint: string;
  durationSecHint: number | null;
  maxMinutes?: number;
  startFromSec?: number;
  signal?: AbortSignal;
  onChunkDone: (info: {
    chunkIndex: number;
    totalChunks: number;
    endSec: number;
    totalDurationSec: number;
    segments: Omit<TranscriptSegment, "seq">[];
  }) => void;
}

async function recoverLocalLoop(
  units: RawWhisperUnit[],
  range: RetryRange,
  chunkPath: string,
  modelPath: string,
  signal?: AbortSignal
) {
  const { startMs, endMs } = range;
  if (endMs <= startMs) throw new RepetitiveTranscriptError();
  const wav = chunkPath + ".retry.wav";
  await extractAudioChunk(chunkPath, startMs / 1000, (endMs - startMs) / 1000, wav, "wav", signal);
  const retry = await transcribeChunkLocalWhisper(
    wav,
    modelPath,
    wav,
    "请使用简体中文标点与准确的英文专有名词。",
    signal
  );
  const repaired = cleanAndShiftWhisperUnits(retry, startMs)
    .filter((u) => u.startMs < endMs)
    .map((u) => ({ ...u, endMs: Math.min(u.endMs, endMs) }));
  if (!repaired.length) throw new RepetitiveTranscriptError();
  return [
    ...units.filter((u) => u.endMs <= startMs),
    ...repaired,
    ...units.filter((u) => u.startMs >= endMs),
  ];
}

export async function transcribeAudioInChunks(options: TranscribeOptions): Promise<{
  transcriptSource: TranscriptSource;
  detectedLanguage: string;
  transcribedSec: number;
  totalDurationSec: number;
}> {
  const {
    sourceAudioPath,
    workDir,
    settings,
    titleHint,
    durationSecHint,
    maxMinutes = 0,
    startFromSec = 0,
    signal,
    onChunkDone,
  } = options;

  const probed = await probeAudioDurationSec(sourceAudioPath, signal);
  signal?.throwIfAborted();
  const totalDurationSec = probed || durationSecHint || CHUNK_DURATION_SEC;
  const targetEndSec =
    maxMinutes > 0 ? Math.min(totalDurationSec, startFromSec + maxMinutes * 60) : totalDurationSec;

  const chunkDir = join(workDir, "chunks");
  mkdirSync(chunkDir, { recursive: true });

  const chunks: Array<{ startSec: number; lenSec: number }> = [];
  for (let s = startFromSec; s < targetEndSec; s += CHUNK_DURATION_SEC) {
    const lenSec = Math.min(CHUNK_DURATION_SEC, targetEndSec - s);
    if (lenSec >= 1) chunks.push({ startSec: s, lenSec });
  }

  const promptHint = `以下是清晰的中文或中英文混合播客与视频内容，主题为「${titleHint.slice(0, 60)}」，请使用准确的简体中文标点与英文专有名词。`;
  const isLocal = settings.asrProvider === "local_whisper";
  const collectedSamples: string[] = [];

  try {
    for (let i = 0; i < chunks.length; i++) {
      if (signal?.aborted) throw new Error("CANCELLED");
      const chunk = chunks[i];
      if (!chunk) continue;

      const ext = isLocal ? "wav" : "mp3";
      const chunkPath = join(chunkDir, `chunk_${i}.${ext}`);
      await extractAudioChunk(sourceAudioPath, chunk.startSec, chunk.lenSec, chunkPath, ext, signal);

      const rawUnits = isLocal
        ? await transcribeChunkLocalWhisper(
            chunkPath,
            settings.whisperModelPath,
            join(chunkDir, `chunk_${i}_out`),
            promptHint,
            signal
          )
        : await transcribeChunkOpenAiApi(chunkPath, settings, promptHint, chunk.lenSec, signal);

      const offset = chunk.startSec * 1000;
      let shifted: RawWhisperUnit[];
      try {
        shifted = cleanAndShiftWhisperUnits(rawUnits, offset);
      } catch (err) {
        if (!isLocal || !(err instanceof RepetitiveTranscriptError) || !err.retryRanges.length) throw err;
        let repaired = rawUnits;
        for (const range of err.retryRanges) {
          repaired = await recoverLocalLoop(repaired, range, chunkPath, settings.whisperModelPath, signal);
        }
        shifted = cleanAndShiftWhisperUnits(repaired, offset);
      }
      const merged = mergeCompactSegments(shifted, 24_000, 190, true).map(({ startMs, endMs, text }) => ({
        startMs,
        endMs,
        text,
      }));

      if (merged.length > 0 && collectedSamples.length < 10) {
        collectedSamples.push(...merged.slice(0, 4).map((m) => m.text));
      }

      signal?.throwIfAborted();
      onChunkDone({
        chunkIndex: i + 1,
        totalChunks: chunks.length,
        totalDurationSec,
        endSec: chunk.startSec + chunk.lenSec,
        segments: merged,
      });

      rmSync(chunkPath, { force: true });
      rmSync(join(chunkDir, `chunk_${i}_out.json`), { force: true });
    }
  } finally {
    rmSync(chunkDir, { recursive: true, force: true });
  }

  return {
    transcriptSource: isLocal ? "whisper_local" : "whisper_api",
    detectedLanguage: detectLanguageFromText(collectedSamples.join(" ")),
    transcribedSec: targetEndSec,
    totalDurationSec,
  };
}
