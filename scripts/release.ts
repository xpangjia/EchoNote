import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inspect, readPublicFile, root } from "./audit";
import { publicPaths } from "./public-files";

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const releaseVersion = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:alpha|beta|rc)\.[1-9]\d*)?$/;

export function checkVersion(value: unknown, tag?: string): string {
  if (
    typeof value !== "string" ||
    !releaseVersion.test(value) ||
    (tag !== undefined && tag !== "v" + value)
  ) {
    throw new Error("版本应为 X.Y.Z 或 X.Y.Z-rc.N，发布标签须为 v 加上相同版本");
  }
  return value;
}

export async function buildSource(tag?: string) {
  if (realpathSync(process.cwd()) !== root) throw new Error("仅允许在当前工程根目录打包");
  const sources = new Map<string, Uint8Array>();
  for (const path of [...publicPaths].sort()) {
    const bytes = readPublicFile(path);
    inspect(path, bytes);
    sources.set(path, bytes);
  }
  const text = (path: string) => new TextDecoder().decode(sources.get(path)!);
  const pkg = JSON.parse(text("package.json"));
  const version = checkVersion(pkg.version, tag);
  if (pkg.name !== "echonote" || pkg.license !== "MIT" || !text("LICENSE").includes("EchoNote contributors"))
    throw new Error("项目名、授权或署名不匹配");
  if (!text("README.md").includes("**v" + version + "**")) throw new Error("请更新 README 的版本");
  const deps = text("licenses/dependencies.md");
  const lock = Bun.JSONC.parse(text("bun.lock")) as { packages: Record<string, [string, ...unknown[]]> };
  if (
    deps.includes("未核实 |") ||
    Object.values(lock.packages).some(([id]) => !deps.includes("| `" + id + "` |"))
  )
    throw new Error("请核对许可证清单和依赖版本");
  const name = "EchoNote-" + version + "-source";
  const entries: Record<string, Uint8Array> = {};
  let manifest = "";
  for (const [path, bytes] of sources) {
    entries[name + "/" + path] = bytes;
    manifest += sha(bytes) + "  " + path + "\n";
  }
  entries[name + "/SHA256SUMS"] = Buffer.from(manifest);
  const archive = await new Bun.Archive(entries, { compress: "gzip" }).blob();
  const bytes = new Uint8Array(await archive.arrayBuffer());
  const check = await new Bun.Archive(bytes).files();
  if (check.size !== sources.size + 1) throw new Error("归档文件数量不符");
  for (const [path, source] of Object.entries(entries)) {
    const file = check.get(path);
    if (!file || sha(new Uint8Array(await file.arrayBuffer())) !== sha(source))
      throw new Error("归档内容校验失败 " + path);
  }
  return { name, bytes, manifest };
}

if (import.meta.main) {
  try {
    const mode = process.argv[2];
    if (!["--pack", "--check"].includes(mode ?? "") || process.argv.length !== 3)
      throw new Error("用法 bun run release:check 或 bun run release:pack");
    const { name, bytes, manifest } = await buildSource(
      process.env.GITHUB_REF_TYPE === "tag" ? process.env.GITHUB_REF_NAME : undefined
    );
    console.log("已核对公开文件", publicPaths.size, "个（另附 SHA256SUMS）");
    if (mode === "--check") console.log(manifest.trimEnd());
    else {
      let out = root;
      for (const part of ["output", "release"]) {
        out = join(out, part);
        if (!existsSync(out)) mkdirSync(out);
        if (realpathSync(out) !== out) throw new Error("输出目录不可使用链接");
      }
      const file = join(out, name + ".tar.gz");
      if (existsSync(file) || existsSync(file + ".sha256"))
        throw new Error("该版本已打包，禁止覆盖。请核对版本或使用全新工作目录。");
      writeFileSync(file, bytes, { flag: "wx" });
      writeFileSync(file + ".sha256", sha(bytes) + "  " + name + ".tar.gz\n", { flag: "wx" });
      console.log("已生成", file, "及 SHA-256 校验文件，未上传。");
    }
  } catch (error) {
    console.error("已停止打包。", error instanceof Error ? error.message : "未能核实文件");
    process.exitCode = 1;
  }
}
