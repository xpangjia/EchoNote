import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isLocalService } from "../../shared/engines";
import type { AppSettings, RuntimeCapabilities } from "../../shared/domain";

function commandExists(cmd: string): boolean {
  return Boolean(Bun.which(cmd));
}

function scanWhisperModels(): string[] {
  const dirs = [
    join(homedir(), ".cache/whisper-cpp"),
    join(homedir(), "models"),
    "/opt/homebrew/share/whisper-cpp",
  ];
  const found: string[] = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    try {
      for (const entry of readdirSync(dir)) {
        if (entry.endsWith(".bin") && entry.toLowerCase().includes("ggml")) {
          if (statSync(join(dir, entry), { throwIfNoEntry: false })?.isFile()) found.push(join(dir, entry));
        }
      }
    } catch {
      continue;
    }
  }
  return Array.from(new Set(found));
}

async function fetchOllamaModels(baseUrl = "http://127.0.0.1:11434"): Promise<{
  available: boolean;
  models: string[];
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const clean = baseUrl.replace(/\/v1\/?$/, "").replace(/\/+$/, "");
    const res = await fetch(`${clean}/v1/models`, { signal: controller.signal, redirect: "error" });
    if (!res.ok) return { available: false, models: [] };
    const json = (await res.json()) as { data?: Array<{ id?: string }> };
    const models = (json.data ?? [])
      .map((m) => m.id)
      .filter((id): id is string => typeof id === "string" && id.length > 0);
    return { available: true, models };
  } catch {
    return { available: false, models: [] };
  } finally {
    clearTimeout(timer);
  }
}

export async function detectRuntimeCapabilities(settings?: AppSettings): Promise<RuntimeCapabilities> {
  const address = settings?.llmProvider === "ollama" ? settings.llmBaseUrl : undefined;
  const ollama =
    !address || !isLocalService(address)
      ? { available: false, models: [] }
      : await fetchOllamaModels(address);
  const translation = settings?.translationProvider === "ollama" ? settings.translationBaseUrl : undefined;
  const translated =
    translation && isLocalService(translation) && translation !== address
      ? await fetchOllamaModels(translation)
      : ollama;
  let configuredWhisperFound = false;
  try {
    configuredWhisperFound = !!settings?.whisperModelPath && statSync(settings.whisperModelPath).isFile();
  } catch {
    configuredWhisperFound = false;
  }
  return {
    configuredWhisperFound,
    translationOllamaAvailable: translated.available,
    translationOllamaModels: translated.models,
    ffprobeAvailable: commandExists("ffprobe"),
    whisperCliAvailable: commandExists("whisper-cli"),
    ffmpegAvailable: commandExists("ffmpeg"),
    ytDlpAvailable: commandExists("yt-dlp"),
    douyinOpenCliAvailable: false,
    whisperModels: scanWhisperModels(),
    ollamaAvailable: ollama.available,
    ollamaModels: ollama.models,
  };
}
