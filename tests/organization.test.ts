import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LibraryState, MediaItemSummary } from "../shared/domain";
import { createApp } from "../server/app";
import { EchoNoteStore } from "../server/db/store";

function library() {
  const dir = mkdtempSync(join(tmpdir(), "echonote-organization-"));
  const path = join(dir, "test.db");
  let store = new EchoNoteStore(path);
  let { app } = createApp({ store, autoStartPipeline: false });
  return {
    get store() {
      return store;
    },
    reopen(migrate?: (db: Database) => void) {
      store.close();
      if (migrate) {
        const db = new Database(path);
        try {
          migrate(db);
        } finally {
          db.close();
        }
      }
      store = new EchoNoteStore(path);
      app = createApp({ store, autoStartPipeline: false }).app;
    },
    add(title: string) {
      return store.importSubtitles(title, [{ seq: 1, startMs: 0, endMs: 1300, text: "朝霞" }], "zh");
    },
    async list(q = ""): Promise<MediaItemSummary[]> {
      const result = await app.request("/api/items?q=" + encodeURIComponent(q));
      return (await result.json()).items;
    },
    async folders() {
      return (await (await app.request("/api/items")).json()).folders;
    },
    folder(method: "POST" | "PATCH" | "DELETE", body?: object, id = "") {
      return app.request("/api/folders" + (id ? "/" + id : ""), {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    },
    patch(id: string, body: string) {
      return app.request(`/api/items/${id}/library`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body,
      });
    },
    async set(id: string, libraryState: LibraryState) {
      const res = await this.patch(id, JSON.stringify({ libraryState }));
      expect(res.status).toBe(200);
      expect((await res.json()).item).toMatchObject({ id, libraryState });
    },
    [Symbol.dispose]() {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("旧归档留在未分类，按节目建文件夹、移动、改名和删除文件夹都保留笔记", async () => {
  using lib = library();
  const original = lib.add("日出");
  await lib.set(original.id, "archived");
  lib.reopen((db) => {
    if (db.query("SELECT 1 FROM pragma_table_info('items') WHERE name='folder_id'").get()) {
      db.exec("ALTER TABLE items DROP COLUMN folder_id");
    }
    db.exec("DROP TABLE IF EXISTS archive_folders");
  });
  expect(await lib.folders()).toEqual([]);
  const archived = { ...original, libraryState: "archived" as const, folderId: null };
  expect(lib.store.getItemDetail(original.id)).toEqual(archived);
  const created = await lib.folder("POST", { name: "  城市漫步  ", itemId: original.id });
  expect(created.status).toBe(201);
  const { folder } = await created.json();
  expect(folder.name).toBe("城市漫步");
  lib.reopen();
  expect(await lib.folders()).toEqual([folder]);
  await lib.set(original.id, "archived");
  expect(lib.store.getItemDetail(original.id)).toEqual({ ...archived, folderId: folder.id });
  const { folder: topic } = await (await lib.folder("POST", { name: "读书" })).json();
  const move = (folderId: string | null) =>
    lib.patch(original.id, JSON.stringify({ libraryState: "archived", folderId }));
  expect((await move(topic.id)).status).toBe(200);
  expect((await lib.folder("PATCH", { name: "文学" }, topic.id)).status).toBe(200);
  expect(await lib.folders()).toContainEqual({ ...topic, name: "文学" });
  expect((await lib.list("朝霞"))[0]?.folderId).toBe(topic.id);
  await lib.set(original.id, "active");
  expect(lib.store.getItemDetail(original.id)).toEqual(original);
  await move(topic.id);
  await move(null);
  expect(lib.store.getItemDetail(original.id)).toEqual(archived);
  await move(topic.id);
  expect((await lib.folder("DELETE", undefined, topic.id)).status).toBe(200);
  lib.reopen();
  expect(lib.store.getItemDetail(original.id)).toEqual(archived);
  expect(await lib.folders()).toEqual([folder]);
});

test("无效文件夹名、重复命名和过期操作不改变笔记或遗留空文件夹", async () => {
  using lib = library();
  const original = lib.add("日出");
  for (const name of ["", "  ", "长".repeat(81), "a\nb"]) {
    expect((await lib.folder("POST", { name })).status).toBe(400);
  }
  const { folder } = await (await lib.folder("POST", { name: "AI" })).json();
  expect((await lib.folder("POST", { name: " ai ", itemId: original.id })).status).toBe(409);
  expect((await lib.folder("POST", { name: "文艺", itemId: "missing" })).status).toBe(404);
  expect((await lib.folder("DELETE", undefined, "missing")).status).toBe(404);
  const patch = (libraryState: LibraryState, folderId: string) =>
    lib.patch(original.id, JSON.stringify({ libraryState, folderId }));
  expect((await patch("pinned", folder.id)).status).toBe(400);
  expect((await patch("archived", "missing")).status).toBe(404);
  expect(await lib.folders()).toEqual([folder]);
  expect(lib.store.getItemDetail(original.id)).toEqual(original);
});

test("旧资料库默认未置顶，归档、重启与恢复保留原内容和修改时间", async () => {
  using lib = library();
  const original = lib.add("日出");
  lib.reopen((db) => db.exec("ALTER TABLE items DROP COLUMN library_rank"));
  expect(lib.store.getItemDetail(original.id)).toEqual({ ...original, libraryState: "active" });
  await lib.set(original.id, "pinned");
  await lib.set(original.id, "archived");
  lib.reopen();
  expect(lib.store.getItemDetail(original.id)).toEqual({ ...original, libraryState: "archived" });
  expect(await lib.list("朝霞")).toMatchObject([{ id: original.id, libraryState: "archived" }]);
  await lib.set(original.id, "active");
  lib.reopen();
  expect(lib.store.getItemDetail(original.id)).toEqual(original);
});

test("置顶按操作先后排序，重复请求不移位，普通和搜索列表均以归档收尾", async () => {
  using lib = library();
  const a = lib.add("第一条");
  const b = lib.add("第二条");
  const c = lib.add("第三条");
  const d = lib.add("第四条");
  await lib.set(b.id, "pinned");
  await lib.set(a.id, "pinned");
  await lib.set(b.id, "pinned");
  await lib.set(d.id, "archived");
  lib.reopen();
  for (const q of ["", "朝霞"]) {
    expect((await lib.list(q)).map((i) => i.id)).toEqual([a.id, b.id, c.id, d.id]);
  }
  await lib.set(a.id, "active");
  expect((await lib.list()).map((i) => i.id)).toEqual([b.id, c.id, a.id, d.id]);
  await lib.set(a.id, "pinned");
  expect((await lib.list())[0]?.id).toBe(a.id);
});

test("归档保留音轨，转写可继续处理，完成后仍留在归档", async () => {
  using lib = library();
  const source = join(lib.store.audioRoot, "sample.m4a");
  await Bun.write(source, "synthetic audio");
  const { id, localAudioPath } = lib.store.importLocalMedia("录音", source, 2);
  lib.store.transitionStage(id, "transcribing", 20, "转写中");
  await lib.set(id, "archived");
  expect(lib.store.getItemDetail(id)).toMatchObject({ stage: "transcribing", progressPercent: 20 });
  lib.store.saveMediaChunk(id, [{ startMs: 0, endMs: 2000, text: "海风" }], 2);
  lib.store.transitionStage(id, "ready", 100, "完成");
  expect((await lib.list("海风"))[0]).toMatchObject({
    id,
    stage: "ready",
    libraryState: "archived",
    hasAudio: true,
  });
  expect(await Bun.file(localAudioPath!).text()).toBe("synthetic audio");
});

test("旧笔记仅在音轨接口可用时提供回听，关闭链接导入不影响本地缓存", async () => {
  using lib = library();
  const remote = lib.add("旧字幕");
  const source = join(lib.store.audioRoot, "source.m4a");
  await Bun.write(source, "cached");
  const cached = lib.store.importLocalMedia("有缓存", source, 3);
  const supported = lib.add("节目");
  lib.reopen((db) => {
    const set = db.query("UPDATE items SET platform=?,audio_url=? WHERE id=?");
    set.run("weibo", "https://video.weibocdn.com/expired", remote.id);
    set.run("douyin", "https://example.org/old", cached.id);
    set.run("xiaoyuzhou", "https://media.xyzcdn.net/sample.mp3", supported.id);
  });
  const list = await lib.list();
  for (const item of [remote, cached, supported]) {
    const expected = item.id !== remote.id;
    expect(list.find((note) => note.id === item.id)?.hasAudio).toBe(expected);
    expect(lib.store.getItemDetail(item.id)?.hasAudio).toBe(expected);
  }
  const { app } = createApp({ store: lib.store, autoStartPipeline: false });
  expect((await app.request(`/api/items/${remote.id}/audio`)).status).toBe(404);
  expect(await (await app.request(`/api/items/${cached.id}/audio`)).text()).toBe("cached");
  expect(lib.store.getItemDetail(remote.id)?.segments).toEqual(remote.segments);
});

test("无效状态、额外字段与不存在的笔记均不会改变原笔记", async () => {
  using lib = library();
  const original = lib.add("日出");
  for (const body of [
    "{",
    "null",
    "{}",
    '{"libraryState":"pin"}',
    '{"libraryState":"pinned","title":"改名"}',
  ]) {
    expect((await lib.patch(original.id, body)).status).toBe(400);
  }
  expect((await lib.patch("missing", '{"libraryState":"active"}')).status).toBe(404);
  expect(lib.store.getItemDetail(original.id)).toEqual(original);
});
