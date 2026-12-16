import { ArrowUpRight, Settings2 } from "lucide-react";
import type { EngineStatus, EngineTask } from "../../shared/engines";
import type { SettingsSection } from "./SettingsDrawer";

export interface EngineGuidance {
  voice: EngineStatus;
  writer: EngineStatus;
  translator: EngineStatus;
  openSettings: (section: SettingsSection) => void;
}

export function needsSetup(status: EngineStatus) {
  return status.state === "missing" || status.state === "unknown";
}

export function EngineHint({
  task,
  status,
  openSettings,
}: {
  task: EngineTask;
  status: EngineStatus;
  openSettings: EngineGuidance["openSettings"];
}) {
  const name = task === "asr" ? "语音转写" : task === "translation" ? "翻译模型" : "文字模型";
  return (
    <div
      className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[13px] leading-relaxed"
      style={{ color: "var(--text-secondary)" }}
    >
      <span className="flex-1 min-w-[180px] break-words">
        {task === "asr"
          ? "没有可用字幕时需要语音转写。"
          : task === "translation"
            ? "翻译与精校会使用所选文字模型。"
            : "总结需要文字模型。"}
        {status.hint}
      </span>
      <button
        type="button"
        onClick={() => openSettings(task)}
        className="inline-flex items-center gap-1 py-1.5 font-medium apple-press cursor-pointer"
        style={{ color: "var(--accent)" }}
      >
        <Settings2 className="w-3.5 h-3.5" />
        {needsSetup(status) ? "配置" : "查看"}
        {name}
        <ArrowUpRight className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
