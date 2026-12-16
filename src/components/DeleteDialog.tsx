import { useId, useLayoutEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";

export function DeleteDialog({
  heading,
  title,
  description,
  onDismiss,
  onDelete,
}: {
  heading: string;
  title: string;
  description: string;
  onDismiss: () => void;
  onDelete: () => Promise<void>;
}) {
  const headingId = useId();
  const bodyId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  async function confirm() {
    setDeleting(true);
    setError("");
    try {
      await onDelete();
      onDismiss();
    } catch (err) {
      setDeleting(false);
      setError(err instanceof Error ? err.message : "未能删除，请重试。");
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby={headingId}
      aria-describedby={bodyId}
      onCancel={(e) => {
        e.preventDefault();
        if (!deleting) onDismiss();
      }}
      onClick={(e) => {
        if (!deleting && e.target === e.currentTarget) onDismiss();
      }}
      className="fixed inset-0 m-auto w-[380px] max-w-[calc(100vw-2rem)] rounded-[22px] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-floating)] backdrop:bg-black/35 backdrop:backdrop-blur-[3px]"
    >
      <div className="p-6">
        <div className="flex items-center gap-3">
          <span className="grid place-items-center rounded-xl bg-[var(--status-danger-soft)] text-[var(--status-danger)] size-10">
            <Trash2 size={19} />
          </span>
          <h2 id={headingId} className="font-display font-semibold text-[18px]">
            {heading}
          </h2>
        </div>
        <div id={bodyId} className="mt-4 space-y-2">
          <p className="font-medium line-clamp-3 [overflow-wrap:anywhere] text-[15px]">{title}</p>
          <p className="text-[14px] text-[var(--text-secondary)] leading-relaxed">{description}</p>
          {error && (
            <p role="alert" className="text-[13px] text-[var(--status-danger)]">
              {error}
            </p>
          )}
        </div>
        <div className="mt-6 grid grid-cols-2 gap-3 text-[14px] font-medium">
          <button
            type="button"
            className="h-11 rounded-xl cursor-pointer apple-press bg-[var(--bg-surface-subtle)]"
            disabled={deleting}
            onClick={onDismiss}
          >
            取消
          </button>
          <button
            type="button"
            className="h-11 rounded-xl cursor-pointer apple-press bg-[#d70015] text-white disabled:opacity-60"
            disabled={deleting}
            onClick={() => void confirm()}
          >
            {deleting ? "正在删除…" : "确认删除"}
          </button>
        </div>
      </div>
    </dialog>
  );
}
