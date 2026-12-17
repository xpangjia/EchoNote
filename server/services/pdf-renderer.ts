import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Browser } from "playwright-core";

export class PdfRenderError extends Error {
  constructor(
    readonly status: 409 | 500 | 503 | 504,
    message: string
  ) {
    super(message);
  }
}

function chromePath(bundled: string) {
  const { CHROME_PATH, LOCALAPPDATA, PROGRAMFILES } = process.env;
  if (CHROME_PATH) return CHROME_PATH;
  const roots =
    process.platform === "win32" ? [LOCALAPPDATA, PROGRAMFILES, process.env["ProgramFiles(x86)"]] : [];
  const candidates = [
    Bun.which("google-chrome"),
    Bun.which("google-chrome-stable"),
    Bun.which("chromium"),
    Bun.which("chromium-browser"),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    join(homedir(), "Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
    ...roots.flatMap((root) =>
      root
        ? [join(root, "Google/Chrome/Application/chrome.exe"), join(root, "Chromium/Application/chrome.exe")]
        : []
    ),
    bundled,
  ];
  return candidates.find((path): path is string => !!path && existsSync(path));
}

let rendering = false;

export async function renderPdf(html: string, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  if (rendering) throw new PdfRenderError(409, "正在生成另一份 PDF，请稍后重试。");
  const stop = AbortSignal.any([signal, AbortSignal.timeout(90_000)]);
  let browser: Browser | undefined;
  let closing: Promise<void> | undefined;
  const close = () => (closing ??= browser?.close().catch(() => {}));
  rendering = true;
  try {
    stop.throwIfAborted();
    const { chromium } = await import("playwright-core");
    stop.throwIfAborted();
    browser = await chromium.launch({
      executablePath: chromePath(chromium.executablePath()),
      chromiumSandbox: true,
      headless: true,
      timeout: 15_000,
    });
    stop.addEventListener("abort", close, { once: true });
    stop.throwIfAborted();
    const page = await browser.newPage({
      offline: true,
      javaScriptEnabled: false,
      serviceWorkers: "block",
      locale: "zh-CN",
    });
    await page.route("**/*", (route) => route.abort());
    await page.setContent(html, { timeout: 0 });
    await page.locator(".cue").evaluateAll((cues) => {
      const oversized = cues.filter((cue) => cue.scrollHeight > cue.clientHeight);
      for (const cue of oversized) cue.classList.add("continued");
    });
    const pdf = await page.pdf({
      format: "A4",
      preferCSSPageSize: true,
      printBackground: true,
      tagged: true,
      outline: true,
    });
    stop.throwIfAborted();
    return new Uint8Array(pdf);
  } catch {
    if (signal.aborted) throw new PdfRenderError(409, "已取消导出 PDF。");
    if (stop.aborted) throw new PdfRenderError(504, "生成 PDF 超时，请减少导出内容后重试。");
    if (!browser)
      throw new PdfRenderError(
        503,
        "无法启动浏览器。请安装 Chrome 或 Chromium，或设置 CHROME_PATH 后重启服务。"
      );
    throw new PdfRenderError(500, "未能生成 PDF，请重试。");
  } finally {
    stop.removeEventListener("abort", close);
    await close();
    rendering = false;
  }
}
