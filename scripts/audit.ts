import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { generated, publicPaths } from "./public-files";

export const root = realpathSync(join(import.meta.dir, ".."));
export const readerScreenshot = "docs/reader.png";
export function assertPublicPath(path: string) {
  if (
    !publicPaths.has(path) ||
    path
      .split("/")
      .some(
        (part) =>
          !/^[A-Za-z0-9_.-]+$/.test(part) ||
          part === "." ||
          part === ".." ||
          /^(?:\.git|\.env(?:\..*)?|\.claude|\.audit|data|node_modules|output|dev-notes|dist|artifacts|checklist.*|claude\.md|.*\.(?:pem|key|db|log))$/i.test(
            part
          )
      )
  )
    throw new Error("路径未获发布许可 " + path);
}

const patterns = {
  privateKey: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/,
  providerKey:
    /\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{22,}|gh[pousr]_[A-Za-z0-9]{28,}|github_pat_[a-zA-Z0-9_]{30,}|(?:AKIA|ASIA)[A-Z\d]{16}|AIza[\w-]{35}|xox[bpaors]-[a-z0-9-]{16,}|hf_[a-zA-Z0-9]{28,})\b/i,
  authorization:
    /(?:bearer\s+[a-z\d._~+/-]{14,}|(?:^|[{,;]\s*|\b(?:const|let|var)\s+)["']?(?:authorization|(?:llm|asr|translation)?api[_-]?key|cookie|access[_-]?token|secret|password)["']?\s*[:=]\s*["'][^"'\s$]+["'])/im,
  unquotedKey: /\b(?:api[_-]?key|access[_-]?token|password|secret)\s*[:=]\s*["']?[a-z0-9_.+/-]{16,}/i,
  environment:
    /(?:^|[?&\s])[\w-]*(?:api[_-]?key|secret|password|token|cookie)\s*=\s*["']?[a-z\d!%._+/-]{8,}/im,
  credentialUrl: /https?:\/\/[^\s\/"':]+:[^\s\/"'@]{1,}@/,
  localHome: /(?:\/(?:Users|home)\/|[a-z]:\\+Users\\+|\/(?:private\/)?var\/folders\/)[^/\s\\]+[/\\]/i,
  mailbox:
    /[a-z0-9.!#$%&'*+_=-]+@(?!example\.(?:org|com|net|invalid)\b|users\.noreply\.github\.com\b|github\.com\b)[a-z0-9.-]+\.[a-z]{2,}\b/i,
  localLink: /\bfile:\/\/\/[a-z0-9]/i,
  encodedFile: /data:[^,\s]+;base64,[A-Za-z0-9+/=]{512}/,
};
export function findings(content: string, path = "") {
  return Object.entries(patterns)
    .filter(([name, rule]) => {
      if (name === "mailbox" && path === "licenses/third-party-licenses.txt") return false;
      if (name === "authorization" && path.startsWith("tests/")) {
        const fixtures =
          /"(?:test(?:-a|-b|-local|-only)?|demo(?:-only|-asr)?|session-(?:asr|llm|translation)|fake-only|key-(?:one|two)|local-demo|new-key|sk-secret-998877|sk-test-1234567890)"/g;
        return rule.test(content.replace(fixtures, '""'));
      }
      return rule.test(content);
    })
    .map(([name]) => name);
}

export function inspect(path: string, bytes: Uint8Array) {
  assertPublicPath(path);
  if (path === readerScreenshot) {
    if (
      createHash("sha256").update(bytes).digest("hex") !==
      "bac23ed49e322a5356e73d9ec5d33f91315e0501bba2b2d1fd3783b552995f4a"
    )
      throw new Error("演示截图已更改，请检查内容和元数据后再更新摘要");
    return;
  }
  if (bytes.includes(0)) throw new Error("禁止未审核的二进制文件 " + path);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (generated.has(path) && generated.get(path) !== text)
    throw new Error("不允许原生解析器进入公开历史 " + path);
  const flags = findings(text, path);
  if (flags.length) throw new Error("请先检查 " + path + " " + flags.join(", "));
}

export function readPublicFile(path: string): Uint8Array {
  assertPublicPath(path);
  const stub = generated.get(path);
  if (stub !== undefined) return Buffer.from(stub);
  const src = join(root, path);
  const stat = lstatSync(src);
  if (!stat.isFile() || stat.nlink !== 1 || realpathSync(src) !== src)
    throw new Error("只能读取项目内的普通文件 " + path);
  return readFileSync(src);
}

function git(...args: string[]) {
  const result = spawnSync("git", ["--no-replace-objects", ...args], {
    cwd: root,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error("无法检查 Git 对象，请使用完整的独立发布仓库");
  return result.stdout;
}
function gitText(...args: string[]) {
  return git(...args)
    .toString("utf8")
    .trimEnd();
}

const privateAuthor =
  /^(?:author|committer|tagger) .* <(?!(?:[^>]*@(?:localhost|users\.noreply\.github\.com)|noreply@github\.com)>)[^>]+>/m;
function validateGit(extra: string[]) {
  if (gitText("rev-parse", "--is-shallow-repository") !== "false") throw new Error("请获取完整历史");
  if (extra.some((id) => !/^([a-f0-9]{40}|[a-f0-9]{64})$/.test(id))) throw new Error("无法验证推送对象");
  const commits = gitText("rev-list", "--all", ...extra)
    .split("\n")
    .filter(Boolean);
  if (!commits.length) throw new Error("未找到可发布的提交");
  const tags = gitText("for-each-ref", "--format=%(objectname)", "refs/tags").split("\n").filter(Boolean);
  for (const ref of new Set([...tags, ...extra])) {
    git("rev-parse", "--verify", ref + "^{commit}");
    let id = ref;
    while (gitText("cat-file", "-t", id) === "tag") {
      const tag = gitText("cat-file", "-p", id);
      if (findings(tag).length || privateAuthor.test(tag)) throw new Error("标签包含敏感信息 " + id);
      id = tag.split("\n")[0]!.slice(7);
    }
  }
  const seen = new Set<string>();
  for (const commit of commits) {
    const metadata = gitText("cat-file", "-p", commit);
    if (findings(metadata).length || privateAuthor.test(metadata))
      throw new Error("提交信息可能包含私密信息或私人邮箱 " + commit.slice(0, 10));
    for (const row of gitText("ls-tree", "-r", "-z", commit).split("\0").filter(Boolean)) {
      const m = /^100(?:644|755) blob ([0-9a-f]+)\t([^\n]+)$/.exec(row);
      if (!m) throw new Error("禁止将符号链接、子模块或特殊文件推送到发布仓库");
      const hash = m[1]!,
        path = m[2]!;
      assertPublicPath(path);
      if (seen.has(row)) continue;
      inspect(path, git("cat-file", "blob", hash));
      seen.add(row);
    }
  }
  console.log("历史检查通过", commits.length, "个提交，", seen.size, "个文件版本");
}

const hook = "#!/bin/sh\nset -eu\nexec bun scripts/audit.ts --pre-push\n";
function installHook() {
  const dir = resolve(root, gitText("rev-parse", "--git-common-dir"), "hooks");
  if (dir !== join(root, ".git/hooks")) throw new Error("仅支持当前项目的独立 Git 目录");
  mkdirSync(dir, { recursive: true });
  if (realpathSync(dir) !== dir) throw new Error("钩子目录不能是链接");
  const path = join(dir, "pre-push");
  if (existsSync(path)) {
    if (readFileSync(path, "utf8") !== hook || !lstatSync(path).isFile() || !(lstatSync(path).mode & 0o111))
      throw new Error("已有其他 pre-push，请保留原设置并手动串联检查");
  } else writeFileSync(path, hook, { mode: 0o755, flag: "wx" });
  console.log("已写入本仓库 .git/hooks/pre-push，请用 git hook run pre-push 验证当前钩子设置");
}
if (import.meta.main) {
  try {
    if (
      realpathSync(process.cwd()) !== root ||
      realpathSync(gitText("rev-parse", "--show-toplevel")) !== root
    )
      throw new Error("必须在本工程 Git 根目录运行");
    const mode = process.argv[2];
    if (mode === "--install-hook") installHook();
    else if (mode === "--git" || mode === "--pre-push") {
      const ids =
        mode === "--pre-push"
          ? (await Bun.stdin.text())
              .split("\n")
              .filter(Boolean)
              .map((row) => row.split(" ")[1] ?? "")
              .filter((sha) => !/^0+$/.test(sha))
          : [];
      validateGit(ids);
    } else throw new Error("选择 --git 或 --install-hook");
  } catch (err) {
    console.error("已阻止发布。", err instanceof Error ? err.message : "检查失败");
    process.exitCode = 1;
  }
}
