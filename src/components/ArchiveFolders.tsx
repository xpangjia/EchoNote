import { useId, useLayoutEffect, useRef, useState } from "react";
import { Folder, FolderPlus, Pencil, Trash2 } from "lucide-react";
import type { ArchiveFolder, MediaItemSummary } from "../../shared/domain";
import { createFolder, renameFolder, updateLibraryState } from "../lib/api";

export type FolderAction =
  | { kind: "move"; item: MediaItemSummary }
  | { kind: "create" }
  | { kind: "rename"; folder: ArchiveFolder };

function folderLabel(name: string) {
  return name === "未分类" || name === "全部归档" ? `文件夹 · ${name}` : name;
}

function dialogLabels(action: FolderAction, creating: boolean) {
  if (action.kind === "rename") return ["重命名文件夹", "保存"];
  if (action.kind === "create") return ["新建文件夹", "创建"];
  if (action.item.libraryState === "archived") return ["移动到文件夹", "确认移动"];
  return ["归档到文件夹", creating ? "创建并归档" : "确认归档"];
}

export function ArchiveFilter({
  folders,
  selected,
  onSelect,
  onEdit,
}: {
  folders: ArchiveFolder[];
  selected: string;
  onSelect: (id: string) => void;
  onEdit: (action: FolderAction | { kind: "deleteFolder"; folder: ArchiveFolder }) => void;
}) {
  const current = folders.find((f) => f.id === selected);
  const iconStyle =
    "grid place-items-center size-10 lg:size-8 rounded-lg cursor-pointer hover:bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)]";
  return (
    <div className="mx-3.5 mb-2 flex items-center gap-0.5">
      <div className="relative flex-1 min-w-0">
        <Folder
          className="absolute left-2 top-1/2 -translate-y-1/2 text-[var(--accent)] pointer-events-none"
          size={15}
        />
        <select
          aria-label="筛选归档文件夹"
          value={selected}
          onChange={(e) => onSelect(e.target.value)}
          className="w-full h-10 lg:h-8 pl-7 pr-6 text-[13px] truncate appearance-none rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] cursor-pointer"
        >
          <option value="">全部归档</option>
          <option value="unfiled">未分类</option>
          {folders.map((f) => (
            <option key={f.id} value={f.id}>
              {folderLabel(f.name)}
            </option>
          ))}
        </select>
      </div>
      <button
        type="button"
        title="新建文件夹"
        aria-label="新建文件夹"
        className={iconStyle}
        onClick={() => onEdit({ kind: "create" })}
      >
        <FolderPlus size={17} />
      </button>
      {current && (
        <>
          <button
            type="button"
            title="重命名文件夹"
            aria-label="重命名文件夹"
            className={iconStyle}
            onClick={() => onEdit({ kind: "rename", folder: current })}
          >
            <Pencil size={15} />
          </button>
          <button
            type="button"
            title="删除文件夹"
            aria-label="删除文件夹"
            className={iconStyle}
            onClick={() => onEdit({ kind: "deleteFolder", folder: current })}
          >
            <Trash2 size={15} />
          </button>
        </>
      )}
    </div>
  );
}

export function FolderDialog({
  action,
  folders,
  onSaved,
  onDismiss,
}: {
  action: FolderAction;
  folders: ArchiveFolder[];
  onSaved: (message: string, select?: string) => Promise<void>;
  onDismiss: () => void;
}) {
  const headingId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const item = action.kind === "move" ? action.item : undefined;
  const archived = item?.libraryState === "archived";
  const program = item?.author.trim();
  const programFolder = program && folders.find((f) => f.name === program);
  const [target, setTarget] = useState(
    item?.folderId ?? (programFolder ? programFolder.id : (folders[0]?.id ?? "new")),
  );
  const [name, setName] = useState(action.kind === "rename" ? action.folder.name : "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const editingName = !item || target === "new";
  const [heading, confirmLabel] = dialogLabels(action, editingName);
  const inputStyle =
    "w-full h-11 rounded-xl px-3 text-[15px] bg-[var(--bg-surface-subtle)] border border-[var(--border-hairline)]";

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    node.querySelector("input")?.select();
    return () => node.close();
  }, []);

  async function save() {
    if (saving) return;
    setError("");
    setSaving(true);
    try {
      if (action.kind === "rename") {
        await renameFolder(action.folder.id, name);
        await onSaved("已重命名文件夹");
      } else if (item && target !== "new") {
        const id = target || null;
        await updateLibraryState(item.id, "archived", id);
        await onSaved(id ? "已移至指定文件夹" : "已移至未分类");
      } else {
        const { folder } = await createFolder(name, item?.id);
        await onSaved(item ? "已创建文件夹并移入笔记" : "已创建文件夹", item ? undefined : folder.id);
      }
      onDismiss();
    } catch (e) {
      setError(e instanceof Error ? e.message : "未能保存，请重试。");
      setSaving(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby={headingId}
      onCancel={(e) => {
        e.preventDefault();
        if (!saving) onDismiss();
      }}
      onClick={(e) => {
        if (!saving && e.target === e.currentTarget) onDismiss();
      }}
      className="fixed inset-0 m-auto w-[380px] max-w-[calc(100vw-2rem)] rounded-[22px] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-floating)] backdrop:bg-black/35 backdrop:backdrop-blur-[3px]"
    >
      <form
        className="p-6 space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <h2 id={headingId} className="flex items-center gap-2 font-display font-semibold text-[18px]">
          <Folder size={20} className="text-[var(--accent)]" />
          {heading}
        </h2>
        {item && (
          <p className="line-clamp-2 [overflow-wrap:anywhere] text-[14px] text-[var(--text-secondary)]">
            {item.title}
          </p>
        )}
        {item && folders.length > 0 && (
          <label className="block">
            <span className="block mb-1.5 text-[13px]">归档位置</span>
            <select
              className={inputStyle}
              value={target}
              onChange={(e) => {
                setTarget(e.target.value);
                setError("");
              }}
              disabled={saving}
            >
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {folderLabel(f.name)}
                </option>
              ))}
              {archived && <option value="">未分类</option>}
              <option value="new">＋ 新建文件夹</option>
            </select>
          </label>
        )}
        {editingName && (
          <div>
            <div className="flex justify-between items-center mb-1.5 text-[13px]">
              <label htmlFor="folder-name">文件夹名称</label>
              {program && !programFolder && (
                <button
                  type="button"
                  className="text-[var(--accent)] cursor-pointer"
                  disabled={saving}
                  onClick={() => setName(program.slice(0, 80))}
                >
                  使用节目名
                </button>
              )}
            </div>
            <input
              id="folder-name"
              type="text"
              maxLength={80}
              className={inputStyle}
              placeholder="例如，科技访谈"
              value={name}
              disabled={saving}
              onChange={(e) => {
                setName(e.target.value);
                setError("");
              }}
            />
          </div>
        )}
        {error && (
          <p role="alert" className="text-[13px] text-[var(--status-danger)]">
            {error}
          </p>
        )}
        <div className="grid grid-cols-2 gap-3 pt-1 text-[14px] font-medium">
          <button
            type="button"
            className="h-11 rounded-xl cursor-pointer apple-press bg-[var(--bg-surface-subtle)]"
            onClick={onDismiss}
            disabled={saving}
          >
            取消
          </button>
          <button
            type="submit"
            className="h-11 rounded-xl cursor-pointer apple-press bg-[var(--accent)] text-white disabled:opacity-50"
            disabled={saving || (editingName ? !name.trim() : archived && target === (item.folderId ?? ""))}
          >
            {saving ? "正在保存…" : confirmLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
}
