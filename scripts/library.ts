import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import fs, {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { z } from "zod";
import { videoExtensions } from "../shared/local-media";

const dbFile = "echonote.db";
const media = /^audio\/[A-Za-z0-9_-]+\/(?:audio|source)\.(?:m4a|mp3|wav|aac|opus|webm|flac|ogg)$/;
const video = /^audio\/[A-Za-z0-9_-]+\/original\.(?:mp4|mov|mkv|webm)$/;
const manifestSchema = z
  .object({
    format: z.literal("echonote-library"),
    version: z.literal(1),
    createdAt: z.string().datetime(),
    bun: z.string(),
    sourceSchemaVersion: z.number().int(),
    itemCount: z.number().int().nonnegative(),
    files: z
      .array(
        z
          .object({
            path: z.string().refine((s) => s === dbFile || media.test(s) || video.test(s)),
            size: z.number().int().nonnegative(),
            sha256: z.string().regex(/^[a-f0-9]{64}$/),
          })
          .strict()
      )
      .min(1),
  })
  .strict();
type Manifest = z.infer<typeof manifestSchema>;

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

function safePath(input: string): string {
  check(input?.trim() && !input.split(/[\\/]/).includes(".."), "路径不能留空或包含 ..");
  const path = resolve(input);
  // macOS exposes /tmp and /var as system aliases for /private/tmp and /private/var.
  return process.platform === "darwin" ? path.replace(/^\/(tmp|var)(?=\/|$)/, "/private/$1") : path;
}

function directory(path: string): void {
  check(lstatSync(path).isDirectory() && realpathSync(path) === path, "目录路径不能使用符号链接");
}

function stamp(path: string): string {
  const file = lstatSync(path, { throwIfNoEntry: false, bigint: true });
  if (!file) return "absent";
  check(file.isFile() && file.nlink === 1n, "只允许普通文件，不支持符号链接或硬链接");
  return [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join("/");
}

function checksum(root: string, path: string) {
  const name = join(root, path);
  directory(dirname(name));
  const before = stamp(name);
  const fd = openSync(name, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(256 * 1024);
    let count;
    while ((count = readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, count));
    check(before === stamp(name), "校验过程中源文件发生变化，请先停止服务");
    return { path, size: fstatSync(fd).size, sha256: hash.digest("hex") };
  } finally {
    closeSync(fd);
  }
}

function copy(source: string, output: string, path: string) {
  const from = join(source, path);
  const to = join(output, path);
  directory(dirname(from));
  const before = stamp(from);
  check(before !== "absent", "数据库或引用的音频不存在");
  mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
  fs.copyFileSync(from, to, constants.COPYFILE_EXCL);
  chmodSync(to, 0o600);
  check(before === stamp(from), "复制过程中源文件发生变化，请先停止服务");
}

function inspect(db: Database) {
  db.exec("PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY");
  const objects = db.query("SELECT type, name, sql FROM sqlite_schema WHERE type <> 'index'").all() as {
    type: string;
    name: string;
    sql: string;
  }[];
  const allowed = new Set([
    "items",
    "archive_folders",
    "transcript_segments",
    "summary_versions",
    "translations",
    "translation_entries",
    "translation_versions",
    "import_failures",
    "app_settings",
    "sqlite_sequence",
  ]);
  for (const obj of objects) {
    check(
      obj.type === "table" && allowed.has(obj.name) && !/VIRTUAL TABLE/i.test(obj.sql),
      "含未支持的表、视图或触发器，请确认数据库版本"
    );
  }
  check(
    db.query<{ integrity_check: string }, []>("PRAGMA integrity_check").get()?.integrity_check === "ok" &&
      !db.query("PRAGMA foreign_key_check").get(),
    "SQLite 完整性校验失败"
  );
  const hasVideo = db.query("SELECT 1 FROM pragma_table_info('items') WHERE name='local_video_ext'").get();
  const rows = db.query(`SELECT id, local_audio_path, ${hasVideo ? "local_video_ext" : "NULL AS local_video_ext"} FROM items ORDER BY id`).all() as {
    id: string;
    local_audio_path: string | null;
    local_video_ext: string | null;
  }[];
  for (const row of rows) {
    check(/^[A-Za-z0-9_-]+$/.test(row.id), "条目编号无效");
    check(row.local_video_ext === null || (row.local_audio_path && videoExtensions.includes(row.local_video_ext)), "视频引用无效");
  }
  return rows;
}

function audioPath(id: string, raw: string): string {
  const path = `audio/${id}/${basename(raw)}`;
  check(media.test(path), "音频不属于支持的 EchoNote 文件");
  return path;
}

function unchanged(root: string, files: string[]) {
  const state = files.map((f) => {
    directory(dirname(join(root, f)));
    return stamp(join(root, f));
  });
  return () => {
    directory(root);
    for (const [i, path] of files.entries()) {
      directory(dirname(join(root, path)));
      check(stamp(join(root, path)) === state[i], "操作过程中源文件发生变化，请先停止服务");
    }
  };
}

function backup(source: string, output: string) {
  // Never open the user's database. SQLite may create WAL sidecars even on a read-only connection.
  const files = [dbFile, dbFile + "-wal", dbFile + "-journal"];
  const checkDatabase = unchanged(source, files);
  check(stamp(join(source, dbFile + "-journal")) === "absent", "数据库存在回滚日志，请先正常关闭服务");
  const scratch = mkdtempSync(join(tmpdir(), "echonote-private-"));
  try {
    copy(source, scratch, dbFile);
    if (stamp(join(source, dbFile + "-wal")) !== "absent") copy(source, scratch, dbFile + "-wal");
    checkDatabase();
    const db = new Database(join(scratch, dbFile));
    let sourceSchemaVersion: number;
    let itemCount: number;
    const audio: string[] = [];
    try {
      const rows = inspect(db);
      itemCount = rows.length;
      sourceSchemaVersion = db.query<{ schema_version: number }, []>("PRAGMA schema_version").get()!
        .schema_version;
      db.exec("PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON");
      db.transaction(() => {
        // Service diagnostics may quote secrets already absent from the session.
        db.exec(`
          DELETE FROM app_settings;
          UPDATE items SET audio_url=NULL, error_message=NULL,
            progress_message=CASE WHEN stage='ready' THEN '已恢复' ELSE '已从备份恢复，请检查任务状态。' END;
          UPDATE translations SET error_message=NULL;
        `);
        const update = db.query("UPDATE items SET local_audio_path=? WHERE id=?");
        for (const { id, local_audio_path: raw, local_video_ext } of rows) {
          if (raw == null) continue;
          const path = audioPath(id, raw);
          check(raw === path || safePath(raw) === join(source, path), "音频越出当前条目目录或包含非法路径");
          audio.push(path);
          if (local_video_ext) audio.push(`audio/${id}/original${local_video_ext}`);
          update.run(path, id);
        }
      })();
      // VACUUM discards free pages and prior credential bytes from the portable file.
      db.query("VACUUM INTO ?").run(join(output, dbFile));
      chmodSync(join(output, dbFile), 0o600);
    } finally {
      db.close();
    }
    const checkAudio = unchanged(source, audio);
    for (const path of audio) copy(source, output, path);
    const manifest: Manifest = {
      format: "echonote-library",
      version: 1,
      createdAt: new Date().toISOString(),
      bun: Bun.version,
      sourceSchemaVersion,
      itemCount,
      files: [checksum(output, dbFile), ...audio.map((path) => checksum(source, path))],
    };
    writeFileSync(join(output, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
    const verified = verify(output);
    checkAudio();
    checkDatabase();
    return verified;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function verify(root: string): Manifest {
  const manifestPath = join(root, "manifest.json");
  check(stamp(manifestPath) !== "absent", "找不到 manifest.json");
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    throw new Error("备份清单不可读");
  }
  const manifest = manifestSchema.parse(raw);
  const expected = new Set(["manifest.json", ...manifest.files.map((entry) => entry.path)]);
  check(expected.has(dbFile) && expected.size === manifest.files.length + 1, "清单缺失数据库或包含重复文件");
  const checkFiles = unchanged(root, [...expected]);
  const parents = new Set(
    [...expected].flatMap((p) => (p.startsWith("audio/") ? ["audio", dirname(p)] : []))
  );
  function inspectDirectory(parent: string) {
    for (const name of readdirSync(join(root, parent))) {
      const path = parent ? parent + "/" + name : name;
      const info = lstatSync(join(root, path));
      if (info.isDirectory() && parents.has(path)) inspectDirectory(path);
      else check(info.isFile() && expected.has(path), "备份含未知文件或符号链接");
    }
  }
  inspectDirectory("");
  for (const entry of manifest.files) {
    const file = checksum(root, entry.path);
    check(file.size === entry.size && file.sha256 === entry.sha256, "文件大小或 SHA-256 不匹配");
  }
  // Only open self-contained snapshots. A WAL-mode file can create sidecars on read.
  const file = openSync(join(root, dbFile), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const header = Buffer.alloc(20);
    readSync(file, header, 0, header.length, 0);
    check(header[18] === 1 && header[19] === 1, "备份必须是独立 SQLite 快照");
  } finally {
    closeSync(file);
  }
  const db = new Database(join(root, dbFile), { readonly: true });
  try {
    const rows = inspect(db);
    check(rows.length === manifest.itemCount, "条目数与清单不符");
    check(
      !db.query("SELECT 1 FROM app_settings LIMIT 1").get() &&
        !db.query("SELECT 1 FROM items WHERE audio_url IS NOT NULL LIMIT 1").get(),
      "备份包含未移除的服务配置或临时媒体链接"
    );
    const unclaimed = new Set(expected);
    for (const { id, local_audio_path: raw, local_video_ext } of rows) {
      if (raw == null) continue;
      check(raw === audioPath(id, raw) && unclaimed.delete(raw), "音频路径与清单不匹配");
      if (local_video_ext) check(unclaimed.delete(`audio/${id}/original${local_video_ext}`), "视频路径与清单不匹配");
    }
    check(unclaimed.size === 2, "备份包含未关联的媒体");
  } finally {
    db.close();
  }
  inspectDirectory("");
  checkFiles();
  return manifest;
}

function restore(source: string, output: string) {
  const manifest = verify(source);
  const checkFiles = unchanged(source, ["manifest.json", ...manifest.files.map((f) => f.path)]);
  for (const file of manifest.files) {
    copy(source, output, file.path);
    check(checksum(output, file.path).sha256 === file.sha256, "恢复文件与清单不匹配");
  }
  const db = new Database(join(output, dbFile));
  try {
    const rows = inspect(db);
    db.transaction(() => {
      const update = db.query("UPDATE items SET local_audio_path=? WHERE id=?");
      for (const { id, local_audio_path: raw } of rows) {
        if (raw != null) update.run(join(output, raw), id);
      }
    })();
    inspect(db);
  } finally {
    db.close();
  }
  checkFiles();
  return manifest;
}

export function library(args: string[]) {
  const [command, input, destination] = args;
  check(
    (args.length === 2 && command === "verify") ||
      (args.length === 3 && (command === "backup" || command === "restore")),
    "用法：bun scripts/library.ts backup 源目录 新备份目录 | verify 备份目录 | restore 备份目录 新资料库目录"
  );
  const source = safePath(input!);
  directory(source);
  if (command === "verify") return verify(source);
  const output = safePath(destination!);
  directory(dirname(output));
  check(output !== source && !output.startsWith(source + sep), "输出不能位于源目录内");
  check(!lstatSync(output, { throwIfNoEntry: false }), "输出目录已存在，请使用新路径");
  mkdirSync(output, { mode: 0o700 });
  try {
    return command === "backup" ? backup(source, output) : restore(source, output);
  } catch (error) {
    rmSync(output, { recursive: true, force: true });
    throw error;
  }
}

if (import.meta.main) {
  try {
    const result = library(process.argv.slice(2));
    const videos = result.files.filter(({ path }) => video.test(path)).length;
    console.log(
      `完成，${result.itemCount} 条笔记，${result.files.length - 1 - videos} 个音频，${videos} 个视频。未包含服务设置，恢复后需重新配置模型。`
    );
  } catch (error) {
    console.error(
      error instanceof z.ZodError ? "备份清单格式无效" : error instanceof Error ? error.message : "操作失败"
    );
    process.exitCode = 1;
  }
}
