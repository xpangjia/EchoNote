import { realpathSync, statSync } from "node:fs";

const cache = new Map<string, string>();
export function toolVersions(step: string, platform: string, localAsr: boolean) {
  const tools: string[] = [];
  if (["youtube", "bilibili"].includes(platform)) tools.push("yt-dlp");
  if (/媒体|转写|音频/.test(step)) tools.push("ffmpeg", "ffprobe");
  if (step.includes("转写") && localAsr) tools.push("whisper-cli");
  return tools
    .flatMap((tool) => {
      try {
        const path = Bun.which(tool);
        if (!path) return [];
        const key = path + ":" + statSync(path).mtimeMs;
        if (!cache.has(key)) {
          const packaged = realpathSync(path).match(/\/Cellar\/[^/]+\/([\w.+-]+)\//)?.[1];
          if (packaged) cache.set(key, packaged);
          else {
            const proc = Bun.spawnSync(
              tool === "yt-dlp" ? [path, "--ignore-config", "--version"] : [path, "-version"],
              { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 1200 }
            );
            const version = proc.stdout
              .toString()
              .split("\n")[0]
              ?.match(/(?:^|version )v?(\d+\.\d+[\w.+-]*)/i)?.[1];
            cache.set(key, version ?? "版本未知");
          }
        }
        return [tool + " " + cache.get(key)];
      } catch {
        return [];
      }
    })
    .join(" · ");
}
