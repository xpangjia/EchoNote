import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import fs from "node:fs";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EchoNoteStore } from "../server/db/store";
import { library } from "../scripts/library";

let temp: string;
let source: string;
let archive: string;
let restored: string;
let id: string;
let audio: string;
let path: string;
let relative: string;
const key = "synthetic-token-never-export";
const cdn = "https://example.invalid/temporary-audio?token=" + "synthetic";
const backup = () => library(["backup", source, archive]);
const verify = () => library(["verify", archive]);
const restore = () => library(["restore", archive, restored]);

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "echonote-archive-"));
  source = join(temp, "原始资料库");
  archive = join(temp, "备份");
  restored = join(temp, "恢复到此");
  path = join(source, "echonote.db");
  const store = new EchoNoteStore(path);
  store.updateSettings({ llmApiKey: key, asrApiKey: key, cookiesBrowser: "fixture" });
  const row = { seq: 1, text: "Test one.", startMs: 0, endMs: 3000 };
  id = store.importSubtitles("公开示例", [row], "en").id;
  store.importSubtitles("仅字幕", [row], "en");
  const job = store.upsertTranslationStart({ itemId: id, targetLang: "zh", model: "fake", totalBatches: 1 });
  store.saveTranslationBatch(job, [{ ...row, sourceText: row.text, translatedText: "第一句。" }], 1);
  store.finishTranslation(job, "ready");
  relative = "audio/" + id + "/audio.m4a";
  audio = join(source, relative);
  mkdirSync(join(source, "audio", id));
  writeFileSync(audio, "synthetic audio");
  writeFileSync(join(source, "audio", id, "temporary.data"), key);
  store.updateMetadata(id, { localAudioPath: audio, audioUrl: cdn });
  store.updateProgress(id, 100, "API response " + key);
  store.close();
});

afterEach(() => rmSync(temp, { recursive: true, force: true }));

test("备份只携带笔记、历史版本及引用的本地音频，迁移到新目录后可重新打开", () => {
  const before = readFileSync(path);
  const manifest = backup();
  expect(manifest.itemCount).toBe(2);
  expect(manifest.files.map((f) => f.path)).toEqual(["echonote.db", relative]);
  expect(verify()).toEqual(manifest);
  expect(readFileSync(path)).toEqual(before);
  const bytes = readFileSync(join(archive, "echonote.db"));
  expect(bytes.includes(key)).toBe(false);
  expect(bytes.includes(cdn)).toBe(false);
  expect(bytes.includes(source)).toBe(false);
  expect(existsSync(join(archive, "audio", id, "temporary.data"))).toBe(false);
  renameSync(archive, archive + "新位置");
  archive += "新位置";
  expect(restore()).toEqual(manifest);
  expect(verify()).toEqual(manifest);
  expect(readFileSync(path)).toEqual(before);
  const next = new EchoNoteStore(join(restored, "echonote.db"));
  const item = next.getItemDetail(id)!;
  expect(item.segments[0]!.text).toBe("Test one.");
  expect(item.translations[0]?.history).toHaveLength(1);
  expect(item.translations[0]?.entries[0]?.translatedText).toBe("第一句。");
  expect(item.audioUrl).toBeNull();
  expect(item.localAudioPath).toBe(realpathSync(join(restored, relative)));
  expect(readFileSync(item.localAudioPath!, "utf8")).toBe("synthetic audio");
  expect(next.getSettings().llmApiKey).toBe("");
  expect(next.getSettings().asrApiKey).toBe("");
  next.close();
});

test("不接受原地、现有、包含 .. 或源目录内部的输出路径", () => {
  expect(() => library(["backup", source, source])).toThrow();
  expect(() => library(["backup", source, join(source, "tmp")])).toThrow();
  expect(() => library(["backup", source, temp + "/../bad"])).toThrow();
  expect(() => library(["backup"])).toThrow();
  mkdirSync(archive);
  writeFileSync(join(archive, "keep"), "preserve");
  expect(backup).toThrow();
  expect(readFileSync(join(archive, "keep"), "utf8")).toBe("preserve");
  expect(existsSync(path)).toBe(true);
});

test("不跟随目录、数据库、音频上的链接，失败不留下半成品", () => {
  const alias = join(temp, "alias");
  symlinkSync(source, alias);
  expect(() => library(["backup", alias, archive])).toThrow();
  const original = join(temp, "original");
  renameSync(audio, original);
  symlinkSync(original, audio);
  expect(backup).toThrow();
  expect(existsSync(archive)).toBe(false);
  unlinkSync(audio);
  linkSync(original, audio);
  expect(backup).toThrow();
  expect(existsSync(archive)).toBe(false);
  unlinkSync(audio);
  renameSync(original, audio);
  renameSync(path, original);
  symlinkSync(original, path);
  expect(backup).toThrow();
  expect(existsSync(archive)).toBe(false);
});

test("拒绝丢失、越界及不属于自己的音频，旧版 source.mp3 能正常备份", () => {
  const update = (raw: string) => {
    const db = new Database(path);
    db.query("UPDATE items SET local_audio_path=? WHERE id=?").run(raw, id);
    db.close();
  };
  for (const raw of [
    join(temp, "audio.m4a"),
    "audio/other/audio.m4a",
    "audio/" + id + "/../" + id + "/audio.m4a",
    "audio/" + id + "/source.mp3",
  ]) {
    update(raw);
    expect(backup).toThrow();
    expect(existsSync(archive)).toBe(false);
  }
  renameSync(audio, join(source, "audio", id, "source.mp3"));
  expect(backup().files[1]!.path).toEqual("audio/" + id + "/source.mp3");
});

test("校验数据库和音频内容，拒绝重复条目、未知文件和篡改过的清单", () => {
  const manifest = backup();
  const manifestPath = join(archive, "manifest.json");
  writeFileSync(manifestPath, JSON.stringify({ ...manifest, files: [...manifest.files, manifest.files[0]] }));
  expect(verify).toThrow();
  writeFileSync(manifestPath, JSON.stringify(manifest).replace(relative, "../original"));
  expect(verify).toThrow();
  writeFileSync(manifestPath, JSON.stringify(manifest));
  symlinkSync(audio, join(archive, "unknown"));
  expect(verify).toThrow();
  unlinkSync(join(archive, "unknown"));
  writeFileSync(join(archive, relative), "damaged");
  expect(restore).toThrow();
  expect(existsSync(restored)).toBe(false);
  cpSync(audio, join(archive, relative));
  expect(verify()).toEqual(manifest);
  writeFileSync(join(archive, "echonote.db"), "damaged database");
  expect(restore).toThrow();
  expect(existsSync(restored)).toBe(false);
});

test("即使重新计算了 SHA-256，也拒绝含外部路径的 SQLite 副本", () => {
  const manifest = backup();
  const path = join(archive, "echonote.db");
  const db = new Database(path);
  db.query("UPDATE items SET local_audio_path=? WHERE id=?").run("../" + relative, id);
  db.close();
  const bytes = readFileSync(path);
  manifest.files[0]!.size = bytes.length;
  manifest.files[0]!.sha256 = createHash("sha256").update(bytes).digest("hex");
  writeFileSync(join(archive, "manifest.json"), JSON.stringify(manifest));
  expect(restore).toThrow();
  expect(existsSync(restored)).toBe(false);
});

test("复制期间音频内容发生变化时拒绝生成备份，源库保持不变", () => {
  const original = fs.copyFileSync;
  const copy = spyOn(fs, "copyFileSync").mockImplementation((from, to, mode) => {
    original(from, to, mode);
    if (String(from).endsWith("audio.m4a")) writeFileSync(audio, "concurrent write");
  });
  try {
    expect(backup).toThrow(/变化/);
    expect(existsSync(archive)).toBe(false);
  } finally {
    copy.mockRestore();
  }
});

test("数据库副本包含已提交但尚未写回主库的 WAL 数据", () => {
  const db = new Database(path);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0");
  db.query("UPDATE items SET title='WAL sample' WHERE id=?").run(id);
  try {
    const before = readFileSync(path + "-wal");
    expect(before.length).toBeGreaterThan(0);
    backup();
    restore();
    expect(readFileSync(path + "-wal")).toEqual(before);
    const next = new EchoNoteStore(join(restored, "echonote.db"));
    expect(next.getItemDetail(id)?.title).toBe("WAL sample");
    next.close();
  } finally {
    db.close();
  }
});

test("命令行在含空格和中文的路径执行备份、校验和还原", () => {
  const script = join(import.meta.dir, "../scripts/library.ts");
  const invoke = (...args: string[]) => Bun.spawnSync([process.execPath, script, ...args]);
  archive = join(temp, "my 备份");
  for (const args of [
    ["backup", source, archive],
    ["verify", archive],
    ["restore", archive, restored],
  ]) {
    const result = invoke(...args);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toContain("2 条笔记，1 个音频");
    expect(result.stdout.toString()).not.toContain(key);
  }
  expect(invoke("restore", archive, restored).exitCode).toBe(1);
});
