import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

type Names = Record<string, string>;
type Locked = [string, string, { dependencies?: Names; peerDependencies?: Names }, string];
const { packages, workspaces } = Bun.JSONC.parse(readFileSync("bun.lock", "utf8")) as {
  packages: Record<string, Locked>;
  workspaces: { "": { dependencies: Names; devDependencies: Names } };
};
const selected = new Set<string>();
function include(key: string) {
  if (selected.has(key)) return;
  const entry = packages[key];
  if (!entry) throw new Error("锁文件缺少依赖 " + key);
  selected.add(key);
  const { dependencies, peerDependencies } = entry[2];
  for (const child of Object.keys({ ...dependencies, ...peerDependencies })) {
    const nested = key + "/" + child;
    if (packages[nested]) include(nested);
    else if (packages[child] || dependencies?.[child]) include(child);
  }
}

for (const name of Object.keys(workspaces[""].dependencies)) include(name);
const runtime = selected.size;
for (const name of Object.keys(workspaces[""].devDependencies)) include(name);

const sections = new Map<string, string[]>();
const exceptions: string[] = [];
for (const key of [...selected].sort()) {
  const [id] = packages[key]!;
  const name = id.slice(0, id.lastIndexOf("@"));
  const parent = key.slice(0, -name.length);
  const dir = join("node_modules", parent, parent ? "node_modules" : "", name);
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  if (manifest.name + "@" + manifest.version !== id || typeof manifest.license !== "string") {
    throw new Error("请先用 bun install --frozen-lockfile 安装并核对 " + id);
  }
  const files = readdirSync(dir)
    .filter((f) => /^(licen[cs]e|copying|copyright|notice|third[-_. ]?party.*notice)/i.test(f))
    .sort();
  if (!files.some((f) => /^(licen[cs]e|copying)/i.test(f))) {
    if (id !== "bun-types@1.4.5" || manifest.license !== "MIT") throw new Error("缺少许可文件，请核对 " + id);
    exceptions.push(
      id +
        " 在 package.json 声明 MIT。该包未附独立许可文件，详见 https://github.com/oven-sh/bun/blob/bun-v1.4.5/LICENSE.md"
    );
  }
  for (const file of files) {
    const text = readFileSync(join(dir, file), "utf8")
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t]+$/gm, "")
      .trimEnd();
    if (!text || text.includes("\0") || text.includes("\uFFFD"))
      throw new Error("无法读取 " + id + "/" + file);
    const source = id + "  [" + manifest.license + "]  " + file;
    const sources = sections.get(text);
    if (sources) sources.push(source);
    else sections.set(text, [source]);
  }
  if (name === "lucide-react") {
    sections.set(
      `The MIT License (MIT)

Copyright (c) 2013-2023 Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`,
      [
        "Feather  [MIT]  " + id + " 的 LICENSE 提及的原始图标",
        "附录文本来自 feather-icons@4.29.2，未引入此包。",
        "https://github.com/feathericons/feather/blob/1b002399e8758fb2bccea4d07312dc9e0f43dcb8/LICENSE",
      ]
    );
  }
}

const summary = `运行依赖 ${runtime} 项，另有开发和构建依赖 ${selected.size - runtime} 项。`;
const content = [
  "EchoNote · 第三方许可与版权声明",
  "",
  summary,
  "根据 bun.lock 的 dependencies 和已锁定的 peerDependencies 递归收录各包根目录的许可与声明。相同文本合并列出来源。",
  "仅通过 optionalDependencies 引入的包和平台专用工具请查阅 licenses/dependencies.md。外部程序、模型见 THIRD_PARTY_NOTICES.md。",
  "使用 bun install --frozen-lockfile 安装后运行 bun scripts/attributions.ts 重新生成。",
  ...exceptions,
  ...Array.from(
    sections,
    ([body, sources]) => "\n" + "=".repeat(72) + "\n" + sources.join("\n") + "\n\n" + body
  ),
  "",
].join("\n");

const target = "licenses/third-party-licenses.txt";
if (process.argv.includes("--check")) {
  if (readFileSync(target, "utf8") !== content)
    throw new Error("请运行 bun scripts/attributions.ts 更新第三方声明");
} else {
  await Bun.write(target, content);
}
console.log(summary, exceptions.join("\n"));
