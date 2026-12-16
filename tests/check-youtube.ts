import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { parseMediaUrl } from "../shared/url-parser";
import { downloadAudioToLocal, MediaResolveError, resolveMediaMetadata } from "../server/adapters/platforms/resolver";

const { positionals, values } = parseArgs({
  args: Bun.argv.slice(2),
  allowPositionals: true,
  options: { audio: { type: "boolean" }, browser: { type: "string" } },
});
const parsed = parseMediaUrl(positionals[0] ?? "");
if (positionals.length !== 1 || !parsed.ok || parsed.value.platform !== "youtube" ||
    (values.browser !== undefined && !["chrome", "edge", "firefox", "safari"].includes(values.browser))) {
  console.error("用法：bun run check:youtube '<YouTube 链接>' [--audio] [--browser chrome|edge|firefox|safari]");
  process.exit(2);
}

const { normalizedUrl } = parsed.value;
const dir = mkdtempSync(join(tmpdir(), "echonote-check-"));
const signal = AbortSignal.timeout(values.audio ? 300_000 : 90_000);
try {
  console.log(values.browser ? `本次检查使用 ${values.browser} 的 Cookie。` : "本次检查未指定浏览器。");
  const media = await resolveMediaMetadata("youtube", normalizedUrl, dir, values.browser, signal);
  if (media.subtitleSegments?.length) {
    console.log(`已解析 ${media.subtitleSegments.length} 段字幕。`);
  } else if (!values.audio) {
    console.error("已获取元数据，未取得可用字幕。要下载完整音轨并检查，请加 --audio。");
    process.exitCode = 3;
  } else {
    const path = await downloadAudioToLocal("youtube", normalizedUrl, media.audioUrl, dir, values.browser, signal);
    const probe = Bun.spawnSync(["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_type", "-of", "csv=p=0", path]);
    if (!probe.success || probe.stdout.toString().trim() !== "audio") {
      throw new MediaResolveError("AUDIO_INVALID", "下载的文件中没有可识别的音轨。");
    }
    console.log("已下载并确认文件包含音轨。");
  }
} catch (error) {
  if (signal.aborted) console.error("YouTube 解析检查超时。");
  else if (error instanceof MediaResolveError) console.error(error.code, error.message);
  else console.error("检查无法完成，请确认本机可执行 yt-dlp 和 ffprobe。");
  process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
