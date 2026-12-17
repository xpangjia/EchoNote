import type { EngineTask } from "../../shared/engines";
import type { DownloadKind } from "../../shared/download";
import type { PdfSelection } from "../../shared/pdf";
import type { ModelProbeResult } from "../../shared/domain";
import type {
  AppSettings,
  ArchiveFolder,
  LibraryState,
  MediaItemDetail,
  MediaItemSummary,
  PublicAppSettings,
  RuntimeCapabilities,
  StreamEvent,
  SummaryPresetId,
  SummaryVersion,
  TargetLanguage,
  TranslationRecord,
  TranslationVersionInfo,
  TranslationEntry,
} from "../../shared/domain";

let confirmedRevision = "";
export function setServiceRevision(revision: string | undefined) {
  confirmedRevision = revision ?? "";
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.method ? { "X-EchoNote-Revision": confirmedRevision } : {}),
      ...(init?.headers ?? {}),
    },
  });

  const data = (await res.json().catch(() => ({}))) as T & {
    error?: { code?: string; message?: string };
  };

  if (!res.ok) {
    throw new Error(data.error?.message || `请求失败（HTTP ${res.status}）`);
  }
  return data;
}

export function proxyCoverUrl(coverUrl: string | null | undefined): string | null {
  if (!coverUrl) return null;
  return `/api/proxy/image?url=${encodeURIComponent(coverUrl)}`;
}

export async function downloadPdf(itemId: string, selection: PdfSelection, signal: AbortSignal) {
  const res = await fetch(`/api/items/${itemId}/export/pdf`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-EchoNote-Revision": confirmedRevision },
    body: JSON.stringify(selection),
    signal,
  });
  if (!res.ok || !res.headers.get("Content-Type")?.startsWith("application/pdf")) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error?.message || "未能生成 PDF，请重试。");
  }
  const file = await res.blob();
  signal.throwIfAborted();
  if (!file.size) throw new Error("导出的 PDF 为空，请重试。");
  const link = document.createElement("a");
  const name = res.headers.get("Content-Disposition")?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  link.download = name ? decodeURIComponent(name) : "EchoNote.pdf";
  link.href = URL.createObjectURL(file);
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

export function fetchItems(q?: string) {
  const suffix = q?.trim() ? `?q=${encodeURIComponent(q.trim())}` : "";
  return requestJson<{ items: MediaItemSummary[]; folders: ArchiveFolder[] }>(`/api/items${suffix}`);
}

export function createFolder(name: string, itemId?: string) {
  return requestJson<{ folder: ArchiveFolder }>("/api/folders", {
    method: "POST",
    body: JSON.stringify({ name, itemId }),
  });
}

export function renameFolder(id: string, name: string) {
  return requestJson<{ folder: ArchiveFolder }>(`/api/folders/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ name }),
  });
}

export function deleteFolder(id: string) {
  return requestJson<{ ok: boolean }>(`/api/folders/${id}`, { method: "DELETE" });
}

export async function fetchItemDetail(id: string): Promise<MediaItemDetail> {
  const data = await requestJson<{ item: MediaItemDetail }>(`/api/items/${id}`);
  return data.item;
}

export interface CaptureOptions {
  input: string;
  summaryPreset: SummaryPresetId;
  summaryInstruction?: string;
  autoSummarize: boolean;
  autoTranslate: boolean;
  targetLang?: TargetLanguage;
  maxMinutes: number;
}

export interface MediaUpload {
  file: File;
  keepVideo?: boolean;
  itemId?: string;
  signal: AbortSignal;
  onProgress: (percent: number) => void;
}

export type CapturePayload = CaptureOptions | File | MediaUpload;

export function importLocalMedia({ file, signal, onProgress, keepVideo, itemId }: MediaUpload, consent: string) {
  return new Promise<MediaItemDetail>((resolve, reject) => {
    signal.throwIfAborted();
    const request = new XMLHttpRequest();
    const query = new URLSearchParams({ name: file.name });
    if (itemId) query.set("itemId", itemId);
    request.open("POST", "/api/local-media?" + query);
    if (keepVideo) request.setRequestHeader("X-EchoNote-Keep-Video", "1");
    request.setRequestHeader("X-EchoNote-Revision", confirmedRevision);
    request.responseType = "json";
    request.setRequestHeader("Content-Type", "application/octet-stream");
    if (consent) request.setRequestHeader("X-EchoNote-ASR", consent);
    const abort = () => request.abort();
    signal.addEventListener("abort", abort, { once: true });
    request.onloadend = () => signal.removeEventListener("abort", abort);
    request.upload.onprogress = (e) => onProgress(Math.floor((100 * e.loaded) / file.size));
    request.onabort = () => reject(new Error("已取消本地导入。"));
    request.onerror = () => reject(new Error("本机连接中断，请检查服务后重试。"));
    request.onload = () => {
      if (request.status === 201 && request.response?.item) resolve(request.response.item);
      else reject(new Error(request.response?.error?.message || "本地导入失败，请检查文件大小和格式。"));
    };
    request.send(file);
  });
}

export async function importSubtitle(file: File, itemId?: string): Promise<MediaItemDetail> {
  const query = new URLSearchParams({ name: file.name });
  if (itemId) query.set("itemId", itemId);
  const data = await requestJson<{ item: MediaItemDetail }>("/api/subtitles?" + query, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: file,
  });
  return data.item;
}

export async function createMediaItem(payload: CaptureOptions): Promise<MediaItemDetail> {
  const data = await requestJson<{ item: MediaItemDetail }>("/api/items", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return data.item;
}

export function updateLibraryState(id: string, libraryState: LibraryState, folderId?: string | null) {
  return requestJson<{ item: MediaItemSummary }>(`/api/items/${id}/library`, {
    method: "PATCH",
    body: JSON.stringify({ libraryState, folderId }),
  });
}

export async function deleteMediaItem(id: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/items/${id}`, { method: "DELETE" });
}

export async function cancelMediaItem(id: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/items/${id}/cancel`, { method: "POST" });
}

export async function retryMediaItem(id: string, maxMinutes?: number, consent?: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/items/${id}/retry`, {
    method: "POST",
    headers: consent ? { "X-EchoNote-ASR": consent } : {},
    body: JSON.stringify({ maxMinutes }),
  });
}

export async function continueFullItem(id: string, consent?: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/items/${id}/continue`, {
    method: "POST",
    headers: consent ? { "X-EchoNote-ASR": consent } : {},
  });
}

export async function regenerateItemSummary(
  itemId: string,
  payload: { preset: SummaryPresetId; instruction: string; async?: boolean }
): Promise<{ started?: boolean; summary?: SummaryVersion }> {
  return requestJson<{ started?: boolean; summary?: SummaryVersion }>(`/api/items/${itemId}/summaries`, {
    method: "POST",
    body: JSON.stringify({ ...payload, async: payload.async ?? true }),
  });
}

export async function deleteItemSummary(itemId: string, summaryId: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/items/${itemId}/summaries/${summaryId}`, {
    method: "DELETE",
  });
}

export async function triggerTranslation(
  itemId: string,
  targetLang: TargetLanguage,
  asyncMode = true,
  regenerate = false
): Promise<{ started?: boolean; translation?: TranslationRecord }> {
  return requestJson(`/api/items/${itemId}/translations`, {
    method: "POST",
    body: JSON.stringify({ targetLang, async: asyncMode, regenerate }),
  });
}

export async function fetchSettings(): Promise<{
  settings: PublicAppSettings;
  capabilities: RuntimeCapabilities;
}> {
  return requestJson("/api/settings");
}

export async function saveSettings(patch: Partial<AppSettings>): Promise<{ settings: PublicAppSettings }> {
  return requestJson("/api/settings", {
    method: "PUT",
    body: JSON.stringify(patch),
  });
}

export async function changeCredential(
  task: EngineTask,
  action: "remember" | "unlock" | "forget"
): Promise<{ settings: PublicAppSettings }> {
  return requestJson("/api/settings/credentials", { method: "POST", body: JSON.stringify({ task, action }) });
}

export async function testEngineSettings(
  patch: Partial<AppSettings>,
  task: EngineTask = "llm",
  list = false,
  sample?: string
): Promise<ModelProbeResult> {
  return requestJson("/api/settings/test", {
    method: "POST",
    body: JSON.stringify({ ...patch, task, list, sample }),
  });
}

export function subscribeItemEvents(itemId: string, onEvent: (event: StreamEvent) => void): () => void {
  const es = new EventSource(`/api/items/${itemId}/events`);
  const eventTypes: StreamEvent["type"][] = [
    "progress",
    "metadata",
    "segments_appended",
    "translation_progress",
    "summary_created",
    "error",
    "done",
  ];

  for (const type of eventTypes) {
    es.addEventListener(type, (e) => {
      let parsed: StreamEvent;
      try {
        parsed = JSON.parse((e as MessageEvent).data) as StreamEvent;
      } catch {
        return;
      }
      onEvent(parsed);
    });
  }

  return () => {
    es.close();
  };
}

export function cancelTranslation(id: string, lang: TargetLanguage) {
  return requestJson("/api/items/" + id + "/translations/" + lang + "/cancel", { method: "POST" });
}
export function fetchTranslationVersion(id: string, lang: TargetLanguage, version: string) {
  return requestJson<{ version: TranslationVersionInfo & { entries: TranslationEntry[] } }>(
    "/api/items/" + id + "/translations/" + lang + "/versions/" + version
  );
}
export function prepareDownload(id: string, kind: DownloadKind, browser: string, signal: AbortSignal) {
  return requestJson<{ url: string }>("/api/items/" + id + "/download/" + kind, {
    method: "POST",
    signal,
    headers: browser ? { "X-EchoNote-Browser": browser } : {},
  });
}

export function clearVideoCopy(id: string) {
  return requestJson<{ ok: boolean }>("/api/items/" + id + "/video-cache", { method: "DELETE" });
}

export function clearAudioCache(id: string) {
  return requestJson("/api/items/" + id + "/audio-cache", { method: "DELETE" });
}
