const publicFiles: Record<string, string[]> = {
  ".": [
    ".bun-version",
    ".gitignore",
    "CONTRIBUTING.md",
    "LICENSE",
    "README.md",
    "SECURITY.md",
    "THIRD_PARTY_NOTICES.md",
    "bun.lock",
    "index.html",
    "package.json",
    "tsconfig.json",
    "vite.config.ts",
  ],
  ".github": ["workflows/verify.yml"],
  docs: [
    "architecture.md",
    "model-guide.md",
    "platforms.md",
    "privacy.md",
    "publishing.md",
    "reader.png",
    "release.md",
    "troubleshooting.md",
  ],
  licenses: ["dependencies.md", "third-party-licenses.txt"],
  scripts: [
    "attributions.ts",
    "audit.ts",
    "desktop-macos.sh",
    "library.ts",
    "notices.ts",
    "public-files.ts",
    "release.ts",
    "site.sh",
  ],
  server: [
    "adapters/asr/transcriber.ts",
    "adapters/llm/client.ts",
    "adapters/platforms/resolver.ts",
    "app.ts",
    "db/store.ts",
    "db/transcript.ts",
    "db/translation-versions.ts",
    "index.ts",
    "services/capabilities.ts",
    "services/download.ts",
    "services/event-bus.ts",
    "services/local-media.ts",
    "services/media-access.ts",
    "services/model-probes.ts",
    "services/pdf-renderer.ts",
    "services/pdf-template.tsx",
    "services/pdf-style.ts",
    "services/pipeline.ts",
    "services/subtitles.ts",
    "services/tool-versions.ts",
  ],
  shared: ["domain.ts", "download.ts", "engines.ts", "local-media.ts", "pdf.ts", "platform-policy.ts", "reader.ts", "url-parser.ts"],
  src: [
    "App.tsx",
    "components/ArchiveFolders.tsx",
    "components/DeleteDialog.tsx",
    "components/EngineHint.tsx",
    "components/FloatingAudioPlayer.tsx",
    "components/NewCaptureView.tsx",
    "components/NoteDetails.tsx",
    "components/PdfExportDialog.tsx",
    "components/PlatformBadge.tsx",
    "components/SettingsDrawer.tsx",
    "components/Sidebar.tsx",
    "components/SourceActions.tsx",
    "components/SummaryPane.tsx",
    "components/TranscriptPane.tsx",
    "components/WorkspaceView.tsx",
    "lib/api.ts",
    "main.tsx",
    "styles/apple.css",
  ],
  tests: [
    "check-youtube.ts",
    "download.test.ts",
    "library-e2e.ts",
    "library.test.ts",
    "local-media.test.ts",
    "m0-foundation.test.ts",
    "m1-m2-backend.test.ts",
    "model-policy.test.ts",
    "offline-import.test.ts",
    "optional-tasks.test.ts",
    "organization.test.ts",
    "pdf-e2e.ts",
    "pdf-renderer.test.ts",
    "pdf.test.ts",
    "preview-e2e.ts",
    "reader-e2e.ts",
    "reader.test.ts",
    "release.test.ts",
    "site.sh",
    "translation-versions.test.ts",
    "wechat.test.ts",
    "youtube-resolver.test.ts",
  ],
};

export const sourcePaths = Object.entries(publicFiles).flatMap(([root, files]) =>
  files.map((file) => (root === "." ? file : root + "/" + file))
);

const disabled = `import { MediaResolveError, type ResolvedMedia } from "./resolver";
function disabled(): never {
  throw new MediaResolveError("PLATFORM_DISABLED","此版本未开放此平台的链接解析，请使用本地文件。");
}
`;
export const generated = new Map<string, string>([
  [
    "server/adapters/platforms/douyin.ts",
    disabled +
      `
export const DOUYIN_APP_UA="EchoNote";
export function throwIfDouyinDenied(_r:Response,_s:string){disabled();}
export async function resolveDouyinNative(_url:string, _signal?: AbortSignal): Promise<ResolvedMedia> {return disabled();}
`,
  ],
  [
    "server/adapters/platforms/weibo.ts",
    disabled +
      `
export const WEIBO_PC_UA="EchoNote";
export async function resolveWeiboNative(_url:string, _signal?: AbortSignal): Promise<ResolvedMedia> {return disabled();}
`,
  ],
]);

export const publicPaths = new Set([...sourcePaths, ...generated.keys()]);
if (publicPaths.size !== sourcePaths.length + generated.size) throw new Error("公开清单存在重复路径");
