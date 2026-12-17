import { useLayoutEffect, useCallback, useEffect, useState, useRef } from "react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { mediaConsent } from "../shared/local-media";
import { isUserMedia } from "../shared/domain";
import { detectPlatformHint } from "../shared/url-parser";
import { connectionId, engineStatus } from "../shared/engines";
import { Menu, Plus, Settings2 } from "lucide-react";
import type {
  ArchiveFolder,
  LibraryState,
  MediaItemDetail,
  MediaItemSummary,
  PublicAppSettings,
  RuntimeCapabilities,
  SummaryPresetId,
  TargetLanguage,
} from "../shared/domain";
import {
  setServiceRevision,
  cancelMediaItem,
  continueFullItem,
  createMediaItem,
  importSubtitle,
  type CapturePayload,
  importLocalMedia,
  deleteItemSummary,
  deleteMediaItem,
  updateLibraryState,
  fetchItemDetail,
  fetchItems,
  fetchSettings,
  regenerateItemSummary,
  retryMediaItem,
  subscribeItemEvents,
  triggerTranslation,
  cancelTranslation,
  clearAudioCache,
  clearVideoCopy,
} from "./lib/api";
import { Sidebar, type LibraryView } from "./components/Sidebar";
import { NewCaptureView } from "./components/NewCaptureView";
import { WorkspaceView } from "./components/WorkspaceView";
import { FloatingAudioPlayer } from "./components/FloatingAudioPlayer";
import { SettingsDrawer, type SettingsSection } from "./components/SettingsDrawer";

function resolveInitialTheme(): "light" | "dark" {
  const saved = localStorage.getItem("echonote-theme");
  if (saved === "light" || saved === "dark") return saved;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function App() {
  const [theme, setTheme] = useState<"light" | "dark">(resolveInitialTheme);
  const [items, setItems] = useState<MediaItemSummary[]>([]);
  const [folders, setFolders] = useState<ArchiveFolder[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeDetail, setActiveDetail] = useState<MediaItemDetail | null>(null);
  const [libraryView, setLibraryView] = useState<LibraryView>("library");
  const [searchQuery, setSearchQuery] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const [settings, setSettings] = useState<PublicAppSettings | null>(null);
  const [capabilities, setCapabilities] = useState<RuntimeCapabilities | null>(null);
  const [settingsFocus, setSettingsFocus] = useState<SettingsSection>();
  useLayoutEffect(() => setServiceRevision(settings?.revision), [settings?.revision]);
  const [verifiedConnection, setVerifiedConnection] = useState<string>();
  const voice = engineStatus("asr", settings, capabilities, verifiedConnection);
  const translator = engineStatus("translation", settings, capabilities, verifiedConnection);
  const writer = engineStatus("llm", settings, capabilities, verifiedConnection);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [currentAudioSec, setCurrentAudioSec] = useState(0);
  const [seekRequest, setSeekRequest] = useState<{ sec: number; nonce: number } | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2400);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("echonote-theme", theme);
  }, [theme]);

  const listVersion = useRef(0);
  const query = useRef(searchQuery);
  const refreshList = useCallback(async () => {
    const request = ++listVersion.current;
    try {
      const list = await fetchItems(query.current);
      if (request === listVersion.current) {
        setItems(list.items);
        setFolders(list.folders);
      }
    } catch (err) {
      if (request === listVersion.current) showToast(err instanceof Error ? err.message : "资料库加载失败");
    }
  }, [showToast]);

  const activeId = useRef(selectedId);
  const detailVersion = useRef(0);
  useEffect(() => {
    activeId.current = selectedId;
    setCurrentAudioSec(0);
    setSeekRequest(null);
  }, [selectedId]);
  const loadDetail = useCallback(
    async (id: string) => {
      if (activeId.current !== id) return;
      const request = ++detailVersion.current;
      try {
        const detail = await fetchItemDetail(id);
        if (activeId.current === id && request === detailVersion.current) setActiveDetail(detail);
      } catch {
        if (activeId.current !== id || request !== detailVersion.current) return;
        setSelectedId((current) => (current === id ? null : current));
        showToast("笔记读取失败，请从资料库重新打开。");
      }
    },
    [showToast]
  );

  useEffect(() => {
    query.current = searchQuery;
    void refreshList();
  }, [refreshList, searchQuery]);

  const refreshSettings = useCallback(async () => {
    const res = await fetchSettings();
    setSettings(res.settings);
    setCapabilities(res.capabilities);
  }, []);
  const detectSettings = useCallback(() => {
    void refreshSettings().catch(() => showToast("未能检测引擎，请在设置中重试。"));
  }, [refreshSettings, showToast]);
  useEffect(detectSettings, [detectSettings]);

  const openSettingsDrawer = useCallback(
    (section?: SettingsSection) => {
      setSettingsFocus(section);
      setSettingsOpen(true);
      detectSettings();
    },
    [detectSettings]
  );

  useEffect(() => {
    if (!selectedId) {
      setActiveDetail(null);
      return;
    }
    void loadDetail(selectedId);

    const unsubscribe = subscribeItemEvents(selectedId, (ev) => {
      if (ev.type === "progress") {
        setActiveDetail((prev) =>
          prev && prev.id === ev.itemId
            ? { ...prev, stage: ev.stage, progressPercent: ev.percent, progressMessage: ev.message }
            : prev
        );
        setItems((prev) =>
          prev.map((it) =>
            it.id === ev.itemId
              ? { ...it, stage: ev.stage, progressPercent: ev.percent, progressMessage: ev.message }
              : it
          )
        );
        return;
      }

      if (ev.type === "metadata") {
        setActiveDetail((prev) =>
          prev && prev.id === ev.itemId
            ? {
                ...prev,
                title: ev.title,
                author: ev.author,
                coverUrl: ev.coverUrl,
                durationSec: ev.durationSec,
                resolverStrategy: ev.resolverStrategy,
              }
            : prev
        );
        void refreshList();
        return;
      }

      if (ev.type === "segments_appended") {
        setActiveDetail((prev) => {
          if (!prev || prev.id !== ev.itemId) return prev;
          const existingSeqs = new Set(prev.segments.map((s) => s.seq));
          const merged = [...prev.segments, ...ev.newSegments.filter((s) => !existingSeqs.has(s.seq))].sort(
            (a, b) => a.seq - b.seq
          );
          return { ...prev, segments: merged, segmentCount: merged.length };
        });
        return;
      }

      if (
        ev.type === "summary_created" ||
        ev.type === "translation_progress" ||
        ev.type === "error" ||
        ev.type === "done"
      ) {
        void loadDetail(selectedId);
        void refreshList();
      }
    });

    return () => unsubscribe();
  }, [selectedId, loadDetail, refreshList]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSelectedId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  function confirmLocalTranscription(scope = ""): string | undefined {
    if (!settings || voice.state === "missing" || voice.state === "unknown") {
      openSettingsDrawer("asr");
      return;
    }
    const consent = mediaConsent(settings);
    if (consent) {
      const host = new URL(settings.asrBaseUrl).host;
      const message =
        scope + "将把音频片段和文件标题发送至 " +
        host +
        " 的 " +
        settings.asrModel +
        " 进行转写，可能产生费用。确认发送吗？";
      if (!window.confirm(message)) return;
    }
    return consent;
  }

  async function handleCreateItem(payload: CapturePayload) {
    setSubmitting(true);
    try {
      let created: MediaItemDetail;
      if (payload instanceof File) created = await importSubtitle(payload);
      else if ("file" in payload) {
        const consent = confirmLocalTranscription();
        if (consent === undefined) return;
        created = await importLocalMedia(payload, consent);
      } else {
        if (
          settings?.cookiesBrowser && ["youtube", "bilibili"].includes(detectPlatformHint(payload.input) ?? "") &&
          !window.confirm(
            "已选择 " +
              settings.cookiesBrowser +
              " 登录态。YouTube 和 B 站的解析工具可能读取浏览器 Cookie，确认继续吗？"
          )
        )
          return;
        created = await createMediaItem(payload);
      }
      setLibraryView("library");
      setSearchQuery("");
      if (!query.current) await refreshList();
      setSelectedId(created.id);
      setActiveDetail(created);
      setCurrentAudioSec(0);
      if (created.platform === "local") showToast("字幕已保存到本机资料库");
      if (created.platform === "local_media")
        showToast(created.localVideoBytes ? "音轨和原视频副本已保存到本机资料库" : "音轨已保存到本机资料库");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLibraryChange(item: MediaItemSummary, next: LibraryState) {
    try {
      const { item: updated } = await updateLibraryState(item.id, next);
      setActiveDetail((current) =>
        current?.id === item.id
          ? { ...current, libraryState: updated.libraryState, folderId: updated.folderId }
          : current
      );
      await refreshList();
      showToast(
        next === "archived"
          ? "已移至归档"
          : next === "pinned"
            ? "已置顶"
            : item.libraryState === "archived"
              ? "已移回资料库"
              : "已取消置顶"
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "未能更新笔记");
    }
  }

  async function handleDeleteItem(id: string) {
    await deleteMediaItem(id);
    if (selectedId === id) {
      setSelectedId(null);
      setActiveDetail(null);
    }
    await refreshList();
    showToast("已删除笔记记录");
  }

  async function handleRegenerateSummary(preset: SummaryPresetId, instruction: string) {
    if (!selectedId) return;
    await regenerateItemSummary(selectedId, { preset, instruction, async: true });
    await loadDetail(selectedId);
    await refreshList();
    showToast("已开始按需求重新生成新版本总结");
  }

  async function handleDeleteSummary(summaryId: string) {
    if (!selectedId) return;
    await deleteItemSummary(selectedId, summaryId);
    await loadDetail(selectedId);
    await refreshList();
    showToast("已删除该总结版本");
  }

  async function handleGenerateTranslation(lang: TargetLanguage, regenerate = false) {
    if (!selectedId) return;
    try {
      await triggerTranslation(selectedId, lang, true, regenerate);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "未能启动翻译");
      return;
    }
    await loadDetail(selectedId);
    showToast("已开始处理文稿");
  }

  const handleSeek = useCallback((sec: number) => {
    setSeekRequest({ sec, nonce: Date.now() });
  }, []);

  return (
    <MotionConfig reducedMotion="user">
      <div className="h-full flex overflow-hidden">
        <Sidebar
          items={items}
          folders={folders}
          onFoldersChanged={async (message) => {
            await refreshList();
            if (selectedId) await loadDetail(selectedId);
            showToast(message);
          }}
          selectedId={selectedId}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          onSelectItem={(id) => setSelectedId(id)}
          onNewCapture={() => setSelectedId(null)}
          view={libraryView}
          onViewChange={setLibraryView}
          onLibraryChange={handleLibraryChange}
          onDeleteItem={handleDeleteItem}
          onOpenSettings={openSettingsDrawer}
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
          mobileOpen={mobileMenuOpen}
          onCloseMobile={() => setMobileMenuOpen(false)}
        />

        <main className="flex-1 min-w-0 h-full flex flex-col overflow-hidden">
          <div
            className="lg:hidden px-4 h-12 flex items-center justify-between border-b apple-glass shrink-0"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="打开资料库"
              className="w-8 h-8 rounded-full flex items-center justify-center apple-press"
            >
              <Menu className="w-5 h-5" />
            </button>
            <span className="font-display font-semibold text-[15px]">
              EchoNote{import.meta.env.MODE === "preview" ? " · 预览版" : ""}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                aria-label="新建笔记"
                className="w-8 h-8 rounded-full flex items-center justify-center apple-press"
              >
                <Plus className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => openSettingsDrawer()}
                aria-label="引擎设置"
                className="w-8 h-8 rounded-full flex items-center justify-center apple-press"
              >
                <Settings2 className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto">
            {selectedId && activeDetail?.id === selectedId ? (
              <WorkspaceView
                key={selectedId}
                voice={voice}
                writer={writer}
                translator={translator}
                openSettings={openSettingsDrawer}
                item={activeDetail}
                currentAudioSec={currentAudioSec}
                onSeekToSec={handleSeek}
                onRegenerateSummary={handleRegenerateSummary}
                onDeleteSummary={handleDeleteSummary}
                onGenerateTranslation={handleGenerateTranslation}
                onCancelTranslation={async (lang) => {
                  await cancelTranslation(activeDetail.id, lang);
                  await loadDetail(activeDetail.id);
                }}
                cookiesBrowser={settings?.cookiesBrowser ?? ""}
                onClearVideo={async () => {
                  await clearVideoCopy(activeDetail.id);
                  await loadDetail(activeDetail.id);
                  showToast("已移除原视频副本，音轨和文稿已保留");
                }}
                onClearCache={async () => {
                  await clearAudioCache(activeDetail.id);
                  await loadDetail(activeDetail.id);
                  await refreshList();
                  showToast("已清理下载的音频，文稿已保留");
                }}
                onCancelJob={async () => {
                  await cancelMediaItem(activeDetail.id);
                  await loadDetail(activeDetail.id);
                }}
                onAttachMedia={async (upload) => {
                  const minutes = activeDetail.attachmentMaxMinutes;
                  const consent = confirmLocalTranscription(minutes ? "转写前 " + minutes + " 分钟。" : "转写完整音频。");
                  if (consent === undefined) return;
                  await importLocalMedia({ ...upload, itemId: activeDetail.id }, consent);
                  await Promise.all([loadDetail(activeDetail.id), refreshList()]);
                  showToast("已补入音轨，保留原视频号链接");
                }}
                onAttachSubtitle={async (file) => {
                  await importSubtitle(file, activeDetail.id);
                  await Promise.all([loadDetail(activeDetail.id), refreshList()]);
                  showToast("已将字幕保存到原笔记");
                }}
                onRetryJob={async () => {
                  const consent = isUserMedia(activeDetail) && activeDetail.hasAudio ? confirmLocalTranscription() : "";
                  if (consent === undefined) return;
                  if (
                    (activeDetail.platform === "youtube" || activeDetail.platform === "bilibili") &&
                    settings?.cookiesBrowser &&
                    !window.confirm(
                      "重试可能让下载工具读取 " + settings.cookiesBrowser + " 的 Cookie。确认继续吗？"
                    )
                  )
                    return;
                  await retryMediaItem(activeDetail.id, undefined, consent);
                  await loadDetail(activeDetail.id);
                }}
                onContinueFull={async () => {
                  const consent = isUserMedia(activeDetail) ? confirmLocalTranscription() : "";
                  if (consent === undefined) return;
                  await continueFullItem(activeDetail.id, consent);
                  await loadDetail(activeDetail.id);
                  showToast("已开始继续转写剩余全集");
                }}
                onToast={showToast}
              />
            ) : selectedId ? (
              <div className="p-8 text-sm">正在读取笔记…</div>
            ) : (
              <NewCaptureView
                voice={voice}
                writer={writer}
                translator={translator}
                openSettings={openSettingsDrawer}
                onSubmit={handleCreateItem}
                submitting={submitting}
              />
            )}
          </div>
        </main>

        <AnimatePresence>
          {activeDetail && activeDetail.id === selectedId && activeDetail.hasAudio ? (
            <FloatingAudioPlayer
              item={activeDetail}
              seekRequest={seekRequest}
              onTimeChange={setCurrentAudioSec}
            />
          ) : null}
        </AnimatePresence>

        <SettingsDrawer
          open={settingsOpen}
          focusSection={settingsFocus}
          onRefresh={refreshSettings}
          onClose={() => setSettingsOpen(false)}
          settings={settings}
          capabilities={capabilities}
          onUpdated={(next, verified, verifiedId) => {
            setVerifiedConnection(verifiedId ?? (verified ? connectionId(next) : undefined));
            setSettings(next);
            detectSettings();
            showToast("引擎配置已保存");
          }}
        />

        <AnimatePresence>
          {toast ? (
            <motion.div
              initial={{ opacity: 0, y: -12, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -12, scale: 0.96 }}
              transition={{ type: "spring", bounce: 0, duration: 0.28 }}
              role="status"
              className="pointer-events-none fixed top-4 left-1/2 -translate-x-1/2 z-[60] px-4 py-2 rounded-full text-[13px] font-medium apple-floating"
            >
              {toast}
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}
