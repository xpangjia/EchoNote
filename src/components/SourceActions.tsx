import { Download, ExternalLink, Link2, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { downloadSource, type DownloadKind } from "../../shared/download";
import type { MediaItemDetail } from "../../shared/domain";
import { prepareDownload } from "../lib/api";
import { DeleteDialog } from "./DeleteDialog";

const action = "inline-flex items-center gap-1 min-h-7 sm:min-h-5 whitespace-nowrap cursor-pointer font-medium hover:underline";

export function SourceActions({
  item,
  showPage,
  cookiesBrowser,
  onToast,
  onClearVideo,
}: {
  item: MediaItemDetail;
  showPage: boolean;
  cookiesBrowser: string;
  onToast: (message: string) => void;
  onClearVideo: () => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [preparing, setPreparing] = useState<DownloadKind | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const hasPage = item.platform !== "local" && item.platform !== "local_media" && /^https?:\/\//i.test(item.sourceUrl);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(item.sourceUrl);
      onToast("已复制原链接");
    } catch {
      window.prompt("浏览器未允许自动复制，请手动复制原链接", item.sourceUrl);
    }
  }

  async function download(kind: DownloadKind) {
    if (pending.current) return;
    const browser = downloadSource(item, kind) === "platform" ? cookiesBrowser : "";
    if (browser && !window.confirm("下载工具将读取 " + browser + " 的 Cookie 以访问该平台。确认继续吗？")) return;
    const controller = new AbortController();
    pending.current = controller;
    setPreparing(kind);
    try {
      const { url } = await prepareDownload(item.id, kind, browser, controller.signal);
      if (controller.signal.aborted) return;
      const link = document.createElement("a");
      link.href = url;
      if (link.origin !== location.origin || link.pathname !== "/api/items/" + item.id + "/download/" + kind)
        throw new Error("下载地址无效，请刷新后重试。");
      link.download = "";
      document.body.append(link);
      link.click();
      link.remove();
    } catch (error) {
      if (!controller.signal.aborted) onToast(error instanceof Error ? error.message : "下载失败，请稍后再试。");
    } finally {
      pending.current = null;
      setPreparing(null);
    }
  }

  return (
    <>
      {hasPage && showPage && (
        <a href={item.sourceUrl} target="_blank" rel="noreferrer" className={action}>
          原始页面 <ExternalLink size={13} aria-hidden />
        </a>
      )}
      {hasPage && (
        <button type="button" className={action} onClick={copyLink}>
          <Link2 size={14} aria-hidden /> 复制原链接
        </button>
      )}
      {preparing ? (
        <button type="button" className={action} onClick={() => pending.current?.abort()}>
          <Loader2 size={14} className="animate-spin" aria-hidden />
          准备{preparing === "audio" ? "音频" : "视频"}中 · 取消
        </button>
      ) : (
        (["audio", "video"] as const).map((kind) => {
          const source = downloadSource(item, kind);
          if (!source) return null;
          const saved = source === "audio-copy" || source === "video-copy";
          return (
            <button
              key={kind}
              type="button"
              className={action + " text-[var(--accent)]"}
              title={saved ? "下载资料库中保存的副本" : "按需联网获取，取决于平台权限和资源可用性，最大 512 MiB"}
              onClick={() => void download(kind)}
            >
              <Download size={13} aria-hidden /> 下载{kind === "audio" ? "音频" : "视频"}
            </button>
          );
        })
      )}
      {!!item.localVideoBytes && (
        <button type="button" className={action} onClick={() => setConfirming(true)}>
          移除视频副本 · {item.localVideoBytes < 1048576
            ? Math.ceil(item.localVideoBytes / 1024) + " KiB"
            : (item.localVideoBytes / 1048576).toFixed(1) + " MiB"}
        </button>
      )}
      {confirming && (
        <DeleteDialog
          heading="移除视频副本？"
          title={item.title}
          description="只移除资料库中的原视频副本。你电脑上的源文件、笔记中的音轨和文稿都会保留。"
          onDismiss={() => setConfirming(false)}
          onDelete={onClearVideo}
        />
      )}
    </>
  );
}
