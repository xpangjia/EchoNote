import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

type Locked = [string, string, unknown, string];
const lock = Bun.JSONC.parse(readFileSync("bun.lock", "utf8")) as { packages: Record<string, Locked> };
const entries = Object.entries(lock.packages);
let unresolved = 0;
let verified = 0;
const online = process.argv.includes("--online");
const lines: string[] = [];
async function inspect(key: string, entry: Locked) {
  const [version, , , integrity] = entry;
  const name = version.slice(0, version.lastIndexOf("@"));
  const ver = version.slice(name.length + 1);
  const parent = key.slice(0, key.length - name.length);
  const file = join("node_modules", parent, parent ? "node_modules" : "", name, "package.json");
  const manifest = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  let license = manifest && manifest.name + "@" + manifest.version === version ? manifest.license : null;
  const url = "https://registry.npmjs.org/" + name.replace("/", "%2f") + "/" + ver;
  let source = license ? "本机" : "待核实";
  if (online && !license && /^[a-z0-9@_.\/-]+$/.test(name) && /^[0-9.+a-z-]+$/.test(ver)) {
    try {
      const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15000) });
      if (res.ok) {
        const m = (await res.json()) as {
          name: string;
          version: string;
          dist: { integrity: string };
          license: string;
        };
        if (m.name === name && m.version === ver && m.dist.integrity === integrity && m.license) {
          license = m.license;
          source = "[npm 校验](" + url + ")";
          verified++;
        }
      }
    } catch {}
  }
  if (!license) unresolved++;
  lines.push("| `" + version + "` | " + (license ?? "未核实") + " | " + source + " |");
}
for (let i = 0; i < entries.length; i += 6)
  await Promise.all(entries.slice(i, i + 6).map(([key, entry]) => inspect(key, entry)));
const summary =
  "锁文件共 " +
  entries.length +
  " 个条目。本机读取 " +
  (entries.length - verified - unresolved) +
  " 个，按 npm 元数据与锁文件完整性值核对 " +
  verified +
  " 个，未核实 " +
  unresolved +
  " 个。";
console.log(summary);
if (unresolved && online) process.exitCode = 1;
await Bun.write(
  "licenses/dependencies.md",
  [
    "# 依赖声明清单",
    "",
    summary,
    "",
    "根据 bun.lock 和各包 package.json 的 license 字段生成。使用 bun scripts/notices.ts --online 可向 npm 查询本机未安装的公开包。声明清单不替代打包二进制或前端资源时应核对的完整文本。源码包不携带 node_modules 或编译产物。",
    "",
    "| 依赖及版本 | 许可证声明 | 来源 |",
    "| --- | --- | --- |",
    ...lines.sort(),
    "",
  ].join("\n")
);
