import { expect, test } from "bun:test";
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { assertPublicPath, findings, inspect } from "../scripts/audit";
import { publicPaths } from "../scripts/public-files";
import { buildSource, checkVersion } from "../scripts/release";
import pkg from "../package.json";

test("未登记的新目录和同目录文件、开发记录和向外引用都不能发布", () => {
  for (const path of [
    "other/private.txt",
    "src/personal.ts",
    "/README.md",
    "../README.md",
    "src/../LICENSE",
    "docs/CHECKLIST.md",
    "claude.md",
    ".claude/settings.json",
    "decisions.tsv",
    "dev-notes/history/old.md",
    ".env.local",
    "data/echonote.db",
    "tests/artifacts/screen.png",
    "output/summary.md",
  ])
    expect(() => assertPublicPath(path)).toThrow();
  expect(() => inspect("src/App.tsx", new Uint8Array([0]))).toThrow();
  expect(() => inspect("docs/reader.png", new Uint8Array([0]))).toThrow();
  expect(() =>
    inspect("server/adapters/platforms/douyin.ts", Buffer.from("unexpected implementation"))
  ).toThrow();
});

test("敏感数据触发检查，错误信息不回显内容", () => {
  for (const probe of [
    "API_KEY=" + "a".repeat(18),
    "someone" + "@private.invalid",
    "OPENAI_API_KEY=" + JSON.stringify("b".repeat(12)),
    "sk-" + "a".repeat(32),
    "Authorization: Bearer " + "a".repeat(24),
    ["-----BEGIN", "PRIVATE KEY-----"].join(" "),
    "/Users/" + "someone/secret.txt",
    "C:\\" + "Users\\someone\\key",
    "https://user:" + "demo@example.org",
  ]) {
    expect(findings(probe).length).toBeGreaterThan(0);
    const failure = () => inspect("README.md", Buffer.from(probe));
    expect(failure).toThrow();
    try {
      failure();
    } catch (err) {
      expect(String(err)).not.toContain(probe);
    }
  }
});

test("版本、标签和文件名必须一致", () => {
  expect(checkVersion("1.0.0", "v1.0.0")).toBe("1.0.0");
  expect(checkVersion("1.1.0-rc.1", "v1.1.0-rc.1")).toBe("1.1.0-rc.1");
  expect(() => checkVersion("1.0.0", "v1.0.1")).toThrow();
  for (const value of ["1.0", "v1.0.0", "1.02.0", "1.0.0-rc.0", "../1.0.0"])
    expect(() => checkVersion(value)).toThrow();
});

test("清单中的路径被替换为软链接或硬链接时拒绝打包", () => {
  const folder = mkdtempSync(join(tmpdir(), "echonote-boundary-"));
  try {
    const project = join(folder, "fixture");
    mkdirSync(join(project, "scripts"), { recursive: true });
    for (const script of ["public-files", "audit", "release"]) {
      copyFileSync("scripts/" + script + ".ts", join(project, "scripts", script + ".ts"));
    }
    const outside = join(folder, "outside");
    const target = join(project, ".bun-version");
    writeFileSync(outside, "external");
    for (const link of [linkSync, symlinkSync]) {
      link(outside, target);
      const result = Bun.spawnSync([process.execPath, "scripts/release.ts", "--pack"], { cwd: project });
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain("普通文件");
      rmSync(target);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("实际源码归档仅含登记内容，校验许可、相对链接和每个文件的摘要", async () => {
  const { name, bytes, manifest } = await buildSource();
  expect(name).toBe("EchoNote-" + pkg.version + "-source");
  const files = await new Bun.Archive(bytes).files();
  expect(files.size).toBe(publicPaths.size + 1);
  expect(await files.get(name + "/SHA256SUMS")!.text()).toEqual(manifest);
  for (const path of [
    "README.md",
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
    "licenses/dependencies.md",
    "licenses/third-party-licenses.txt",
    "docs/reader.png",
  ])
    expect(files.has(name + "/" + path)).toBe(true);
  expect(await files.get(name + "/LICENSE")!.text()).toContain("EchoNote contributors");
  for (const [path, file] of files) {
    const relative = path.slice(name.length + 1);
    if (relative === "SHA256SUMS") continue;
    assertPublicPath(relative);
    const digest = createHash("sha256")
      .update(new Uint8Array(await file.arrayBuffer()))
      .digest("hex");
    expect(manifest).toContain(digest + "  " + relative + "\n");
    if (!path.endsWith(".md")) continue;
    for (const [, link] of (await file.text()).matchAll(/\]\(([^)\s]+)\)/g)) {
      if (!link || /^(?:https?:|#)/.test(link)) continue;
      const target = new URL(link, "https://example.invalid/" + path).pathname.slice(1);
      expect(files.has(decodeURIComponent(target)), path + " → " + target).toBe(true);
    }
  }
});
