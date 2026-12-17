import { GitBranch } from "lucide-react";
import {
  PLATFORM_REGISTRY,
  RESOLVER_STRATEGY_REGISTRY,
  type ItemSource,
  type ResolverStrategyId,
} from "../../shared/domain";

interface PlatformBadgeProps {
  platform: ItemSource;
  size?: "sm" | "md";
}

const STYLES: Record<ItemSource, { bg: string; color: string }> = {
  local_media: { bg: "rgba(22, 130, 108, 0.13)", color: "var(--status-success)" },
  local: { bg: "rgba(22, 130, 108, 0.13)", color: "var(--status-success)" },
  xiaoyuzhou: { bg: "rgba(50, 168, 255, 0.14)", color: "#007AFF" },
  youtube: { bg: "rgba(255, 59, 48, 0.12)", color: "#D70015" },
  wechat: { bg: "rgba(7, 153, 102, 0.13)", color: "var(--status-success)" },
  bilibili: { bg: "rgba(251, 114, 153, 0.15)", color: "#E0457B" },
  douyin: { bg: "rgba(110, 110, 115, 0.16)", color: "var(--text-primary)" },
  weibo: { bg: "rgba(230, 102, 22, 0.14)", color: "#C84B00" },
};

export function PlatformBadge({ platform, size = "sm" }: PlatformBadgeProps) {
  const meta = PLATFORM_REGISTRY[platform];
  const st = STYLES[platform];
  const pad = size === "sm" ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-1 text-xs";

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full font-medium tracking-[0.01em] shrink-0 ${pad}`}
      style={{ backgroundColor: st.bg, color: `color-mix(in srgb, ${st.color} 58%, var(--text-primary))` }}
    >
      <span
        className="w-1.5 h-1.5 rounded-full"
        style={{ backgroundColor: "currentColor" }}
        aria-hidden="true"
      />
      {meta.shortLabel}
    </span>
  );
}

interface ResolverBadgeProps {
  strategy: ResolverStrategyId | null | undefined;
}

export function ResolverBadge({ strategy }: ResolverBadgeProps) {
  if (!strategy) return null;
  const meta = RESOLVER_STRATEGY_REGISTRY[strategy];
  if (!meta) return null;

  return (
    <span
      title={meta.description}
      className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11.5px] font-medium shrink-0 border"
      style={{
        backgroundColor: "var(--bg-surface-subtle)",
        borderColor: "var(--border-hairline)",
        color: "var(--text-secondary)",
      }}
    >
      <GitBranch className="w-3 h-3 opacity-75" aria-hidden="true" />
      <span>{meta.label}</span>
    </span>
  );
}
