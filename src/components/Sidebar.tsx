import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Archive,
  ArchiveRestore,
  AudioWaveform,
  ChevronRight,
  Ellipsis,
  Folder,
  FolderInput,
  Library,
  Moon,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings2,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import {
  ACTIVE_STAGES,
  formatDurationSec,
  type ArchiveFolder,
  type LibraryState,
  type MediaItemSummary,
} from "../../shared/domain";
import { deleteFolder, proxyCoverUrl } from "../lib/api";
import { ArchiveFilter, FolderDialog, type FolderAction } from "./ArchiveFolders";
import { version } from "../../package.json";
import { DeleteDialog } from "./DeleteDialog";
import { PlatformBadge } from "./PlatformBadge";

export type LibraryView = "library" | "archived";

interface SidebarProps {
  items: MediaItemSummary[];
  folders: ArchiveFolder[];
  onFoldersChanged: (message: string) => Promise<void>;
  selectedId: string | null;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onSelectItem: (id: string) => void;
  onNewCapture: () => void;
  view: LibraryView;
  onViewChange: (view: LibraryView) => void;
  onLibraryChange: (item: MediaItemSummary, state: LibraryState) => Promise<void>;
  onDeleteItem: (id: string) => Promise<void>;
  onOpenSettings: () => void;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function Sidebar({
  items,
  folders,
  onFoldersChanged,
  selectedId,
  searchQuery,
  onSearchChange,
  onSelectItem,
  onNewCapture,
  onDeleteItem,
  onOpenSettings,
  theme,
  onToggleTheme,
  view,
  onViewChange,
  onLibraryChange,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const [popup, setPopup] = useState<
    | (NoteTarget & { kind: "actions" | "delete" })
    | FolderAction
    | { kind: "deleteFolder"; folder: ArchiveFolder }
    | null
  >(null);
  const [folderFilter, setFolderFilter] = useState("");
  const [pending, setPending] = useState(false);
  const moved = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (pending) return;
    const trigger = moved.current;
    if (trigger && document.activeElement === trigger)
      trigger.parentElement?.scrollIntoView({ block: "nearest" });
    moved.current = null;
  }, [pending]);
  const dismiss = useCallback(() => setPopup(null), []);
  const groups = {
    library: items.filter((item) => item.libraryState !== "archived"),
    archived: items.filter((item) => item.libraryState === "archived"),
  };
  const folderNames = new Map(folders.map((folder) => [folder.id, folder.name]));
  const selected = folderFilter === "unfiled" || folderNames.has(folderFilter) ? folderFilter : "";
  const visible =
    view === "archived" && selected
      ? groups.archived.filter((item) => (item.folderId ?? "unfiled") === selected)
      : groups[view];

  const content = (
    <div
      className="flex flex-col h-full w-[276px] max-w-[100vw] select-none border-r apple-sidebar-glass"
      style={{ borderColor: "var(--border-hairline)" }}
    >
      <div className="px-4 pt-4 pb-3 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => {
            onNewCapture();
            onCloseMobile();
          }}
          className="flex items-center gap-2.5 text-left apple-press rounded-xl py-1 pr-2"
        >
          <div
            className="w-8 h-8 rounded-[10px] flex items-center justify-center text-white shrink-0"
            style={{ backgroundColor: "var(--accent)" }}
          >
            <AudioWaveform className="w-4 h-4" strokeWidth={2.2} />
          </div>
          <div>
            <div className="font-display font-semibold text-[15px] tracking-[-0.015em] leading-tight">
              EchoNote{" "}
              <span className="text-[11px] font-normal text-[var(--text-secondary)]">v{version}</span>
            </div>
            <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
              {import.meta.env.MODE === "preview" ? "预览版 · 独立资料库" : "声迹笔记"}
            </div>
          </div>
        </button>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === "light" ? "切换深色外观" : "切换浅色外观"}
            title={theme === "light" ? "切换深色外观" : "切换浅色外观"}
            className="w-8 h-8 rounded-full flex items-center justify-center apple-press hover:bg-black/5 dark:hover:bg-white/10"
            style={{ color: "var(--text-secondary)" }}
          >
            {theme === "light" ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="关闭侧边栏"
            className="lg:hidden w-8 h-8 rounded-full flex items-center justify-center apple-press"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="px-3.5 pb-3 space-y-2.5">
        <button
          type="button"
          onClick={() => {
            onNewCapture();
            onCloseMobile();
          }}
          className="w-full h-10 rounded-xl font-medium text-[14px] text-white flex items-center justify-center gap-1.5 apple-press cursor-pointer"
          style={{ backgroundColor: "var(--accent)" }}
        >
          <Plus className="w-4 h-4" strokeWidth={2.2} />
          新建笔记
        </button>

        <div className="relative">
          <Search
            className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            style={{ color: "var(--text-tertiary)" }}
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="搜索标题、文稿、译文或总结"
            className="w-full h-9 pl-8.5 pr-3 rounded-[10px] text-[13px] border-0 transition-colors"
            style={{
              backgroundColor: "var(--bg-surface-subtle)",
              color: "var(--text-primary)",
            }}
          />
        </div>
      </div>

      <div
        role="group"
        aria-label="笔记范围"
        className="mx-3.5 mb-3 rounded-[11px] bg-[var(--bg-surface-subtle)] p-1 flex gap-1"
      >
        {(["library", "archived"] as const).map((scope) => {
          const selected = view === scope;
          return (
            <button
              key={scope}
              type="button"
              aria-pressed={selected}
              className="flex flex-1 items-center justify-center gap-1.5 h-9 lg:h-8 text-[13px] font-medium rounded-lg cursor-pointer apple-press"
              style={{
                backgroundColor: selected ? "var(--bg-surface)" : "transparent",
                color: selected ? "var(--text-primary)" : "var(--text-secondary)",
                boxShadow: selected ? "var(--shadow-card)" : "none",
              }}
              onClick={() => {
                setFolderFilter("");
                onViewChange(scope);
              }}
            >
              {scope === "library" ? <Library size={14} /> : <Archive size={14} />}
              {scope === "library" ? "资料库" : "已归档"}
              <span className="text-xs tabular-nums text-[var(--text-secondary)]">
                {groups[scope].length}
              </span>
            </button>
          );
        })}
      </div>

      {view === "archived" && (
        <ArchiveFilter folders={folders} selected={selected} onSelect={setFolderFilter} onEdit={setPopup} />
      )}

      <div key={view + selected} className="flex-1 min-h-0 overflow-y-auto px-2.5 pb-4 space-y-1">
        {visible.length === 0 ? (
          <div className="px-3 py-10 text-center text-[13px] text-[var(--text-secondary)]">
            {searchQuery
              ? "没有匹配的笔记"
              : view === "archived" && selected
                ? "这个文件夹里还没有笔记"
                : view === "archived"
                  ? "归档的笔记会保留在这里"
                  : "打开示例或导入字幕，即可开始"}
          </div>
        ) : (
          visible.map((item) => {
            const active = item.id === selectedId;
            const running = ACTIVE_STAGES.has(item.stage);
            const pinned = item.libraryState === "pinned";
            const cover = proxyCoverUrl(item.coverUrl);
            const expanded = popup?.kind === "actions" && popup.item.id === item.id;

            return (
              <div
                key={item.id}
                className="flex items-center rounded-xl transition-colors hover:bg-[var(--bg-surface-subtle)]"
                style={
                  active
                    ? { backgroundColor: "var(--bg-surface)", boxShadow: "var(--shadow-card)" }
                    : undefined
                }
              >
                <button
                  type="button"
                  aria-current={active ? "true" : undefined}
                  onClick={() => {
                    onSelectItem(item.id);
                    onCloseMobile();
                  }}
                  className="flex items-center flex-1 min-w-0 gap-2.5 p-2.5 pr-0 rounded-xl cursor-pointer apple-press text-left"
                >
                  <span className="relative shrink-0">
                    <span className="size-11 rounded-[10px] overflow-hidden flex items-center justify-center border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)]">
                      {cover ? (
                        <img src={cover} alt="" className="w-full h-full object-cover" loading="lazy" />
                      ) : (
                        <AudioWaveform className="w-4 h-4 text-[var(--text-tertiary)]" />
                      )}
                    </span>
                    {pinned && (
                      <span
                        title="已置顶"
                        className="absolute -top-1 -left-1 grid place-items-center size-[18px] rounded-full bg-[var(--accent)] text-white shadow-sm"
                      >
                        <Pin size={11} fill="currentColor" strokeWidth={1.5} />
                        <span className="sr-only">已置顶</span>
                      </span>
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="text-[13.5px] font-medium leading-snug line-clamp-2 [overflow-wrap:anywhere]">
                      {item.title}
                    </span>
                    <span className="mt-1.5 flex items-center gap-x-1.5 gap-y-1 flex-wrap text-[11px] text-[var(--text-secondary)]">
                      <PlatformBadge platform={item.platform} size="sm" />
                      {item.durationSec ? (
                        <span className="font-mono-num">{formatDurationSec(item.durationSec)}</span>
                      ) : null}
                      {running ? (
                        <span className="font-medium tabular-nums text-[var(--accent)]">
                          {item.progressPercent}%
                        </span>
                      ) : item.stage === "awaiting_media" ? (
                        <span className="font-medium text-[var(--status-warning)]">待补充</span>
                      ) : item.stage === "failed" ? (
                        <span className="font-medium text-[var(--status-danger)]">失败</span>
                      ) : item.summaryCount > 0 ? (
                        <span>{item.summaryCount}版总结</span>
                      ) : null}
                    </span>
                    {item.folderId && !selected && (
                      <span className="mt-1 flex items-center gap-1 text-[11px] text-[var(--text-secondary)]">
                        <Folder size={12} className="shrink-0" />
                        <span className="truncate">{folderNames.get(item.folderId)}</span>
                      </span>
                    )}
                  </span>
                </button>
                <button
                  type="button"
                  title="更多操作"
                  aria-label={`更多操作 · ${item.title}`}
                  aria-expanded={expanded}
                  aria-controls={expanded ? "note-actions" : undefined}
                  aria-haspopup="menu"
                  aria-disabled={pending}
                  className="grid size-11 lg:size-9 shrink-0 place-items-center mr-1 cursor-pointer rounded-full text-[var(--text-secondary)] hover:bg-[var(--border-hairline)] aria-expanded:bg-[var(--accent-soft)] aria-expanded:text-[var(--accent)]"
                  onClick={(event) => {
                    if (pending) return;
                    setPopup(expanded ? null : { kind: "actions", item, trigger: event.currentTarget });
                  }}
                >
                  <Ellipsis size={18} />
                </button>
              </div>
            );
          })
        )}
      </div>

      <div className="p-3 border-t border-[var(--border-hairline)]">
        <button
          type="button"
          onClick={() => {
            onOpenSettings();
            onCloseMobile();
          }}
          className="w-full px-3 h-11 rounded-xl flex items-center gap-2.5 text-[14px] font-medium cursor-pointer apple-press hover:bg-[var(--bg-surface-subtle)]"
        >
          <Settings2 size={17} className="text-[var(--text-secondary)]" />
          引擎设置
          <ChevronRight size={15} className="ml-auto text-[var(--text-secondary)]" />
        </button>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block h-full shrink-0">{content}</aside>

      <AnimatePresence>
        {mobileOpen ? (
          <div className="fixed inset-0 z-50 lg:hidden flex">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.22 }}
              onClick={onCloseMobile}
              className="fixed inset-0 bg-black/35 backdrop-blur-[2px]"
            />
            <motion.div
              initial={{ x: -290 }}
              animate={{ x: 0 }}
              exit={{ x: -290 }}
              transition={{ type: "spring", bounce: 0, duration: 0.36 }}
              className="relative z-10 h-full"
            >
              {content}
            </motion.div>
          </div>
        ) : null}
      </AnimatePresence>
      {popup?.kind === "actions" && (
        <ItemMenu
          item={popup.item}
          trigger={popup.trigger}
          onDismiss={dismiss}
          onMove={() => {
            popup.trigger.focus({ preventScroll: true });
            setPopup({ kind: "move", item: popup.item });
          }}
          onDelete={() => {
            popup.trigger.focus({ preventScroll: true });
            setPopup({ ...popup, kind: "delete" });
          }}
          onChange={(next) => {
            popup.trigger.focus({ preventScroll: true });
            moved.current = popup.trigger;
            dismiss();
            setPending(true);
            void onLibraryChange(popup.item, next).finally(() => setPending(false));
          }}
        />
      )}
      {popup?.kind === "delete" && (
        <DeleteDialog
          heading="删除这条笔记？"
          title={popup.item.title}
          description="文稿、译文、总结、音轨和已保留的视频副本将一并删除，无法撤销。原始文件和已导出的内容会保留。"
          onDelete={() => onDeleteItem(popup.item.id)}
          onDismiss={dismiss}
        />
      )}
      {popup?.kind === "deleteFolder" && (
        <DeleteDialog
          heading="删除这个文件夹？"
          title={popup.folder.name}
          description="文件夹中的笔记会移到已归档的「未分类」，所有内容都会保留。"
          onDelete={async () => {
            await deleteFolder(popup.folder.id);
            setFolderFilter("unfiled");
            await onFoldersChanged("已删除文件夹，笔记仍在归档");
          }}
          onDismiss={dismiss}
        />
      )}
      {(popup?.kind === "create" || popup?.kind === "move" || popup?.kind === "rename") && (
        <FolderDialog
          action={popup}
          folders={folders}
          onDismiss={dismiss}
          onSaved={async (message, id) => {
            await onFoldersChanged(message);
            if (id) setFolderFilter(id);
          }}
        />
      )}
    </>
  );
}

type NoteTarget = {
  item: MediaItemSummary;
  trigger: HTMLButtonElement;
};

function ItemMenu({
  item,
  trigger,
  onChange,
  onMove,
  onDismiss,
  onDelete,
}: NoteTarget & {
  onChange: (state: LibraryState) => void;
  onMove: () => void;
  onDismiss: () => void;
  onDelete: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const pinned = item.libraryState === "pinned";
  const archived = item.libraryState === "archived";

  useLayoutEffect(() => {
    const panel = menu.current!;
    const anchor = trigger.getBoundingClientRect();
    panel.style.left = Math.max(8, anchor.right - panel.offsetWidth) + "px";
    const below = anchor.bottom + 4;
    const top =
      below + panel.offsetHeight <= window.innerHeight - 8 ? below : anchor.top - panel.offsetHeight - 4;
    panel.style.top = Math.max(8, top) + "px";
    panel.querySelector("button")?.focus({ preventScroll: true });
    const outside = (event: Event) => {
      if (!panel.contains(event.target as Node) && !trigger.contains(event.target as Node)) onDismiss();
    };
    const onScroll = () => {
      if (trigger.getBoundingClientRect().top !== anchor.top) onDismiss();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onDismiss);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onDismiss);
    };
  }, [trigger, onDismiss]);

  const action =
    "flex w-full items-center gap-2.5 rounded-lg px-3 h-11 lg:h-10 text-[14px] hover:bg-[var(--bg-surface-subtle)] focus-visible:bg-[var(--bg-surface-subtle)] cursor-pointer";
  return (
    <div
      id="note-actions"
      role="menu"
      aria-label="笔记操作"
      ref={menu}
      className="fixed z-[70] w-44 max-h-[calc(100dvh-1rem)] overflow-y-auto rounded-2xl p-1.5 border border-[var(--border-hairline)] bg-[var(--bg-surface)] shadow-[var(--shadow-floating)]"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          trigger.focus({ preventScroll: true });
          onDismiss();
          return;
        }
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        const options = [...e.currentTarget.querySelectorAll("button")];
        const current = options.indexOf(document.activeElement as HTMLButtonElement);
        const next =
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? options.length - 1
              : (current + (e.key === "ArrowUp" ? -1 : 1) + options.length) % options.length;
        options[next]?.focus();
      }}
    >
      {!archived && (
        <button
          type="button"
          role="menuitem"
          className={action}
          onClick={() => onChange(pinned ? "active" : "pinned")}
        >
          {pinned ? <PinOff size={16} /> : <Pin size={16} />}
          {pinned ? "取消置顶" : "置顶"}
        </button>
      )}
      <button type="button" role="menuitem" className={action} onClick={onMove}>
        <FolderInput size={16} />
        {archived ? "移动到文件夹" : "归档到文件夹"}
      </button>
      <button
        type="button"
        role="menuitem"
        className={action}
        onClick={() => onChange(archived ? "active" : "archived")}
      >
        {archived ? <ArchiveRestore size={16} /> : <Archive size={16} />}
        {archived ? "取消归档" : "归档"}
      </button>
      <div className="h-px mx-2 my-1 bg-[var(--border-hairline)]" />
      <button
        type="button"
        role="menuitem"
        className={action + " text-[var(--status-danger)]"}
        onClick={onDelete}
      >
        <Trash2 size={16} />
        删除笔记
      </button>
    </div>
  );
}
