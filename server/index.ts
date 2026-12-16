import { Database } from "bun:sqlite";
import { mkdirSync, realpathSync, existsSync } from "node:fs";
import { dirname, basename } from "node:path";
import { join } from "node:path";
import { EchoNoteStore } from "./db/store";
import { maxMediaBytes } from "../shared/local-media";
import { createApp } from "./app";

const preview = process.argv.includes("--preview");
const PORT = preview ? 22604 : Number(process.env.PORT ?? 22600);
const HOST = preview ? "127.0.0.1" : (process.env.HOST ?? "127.0.0.1");
if (HOST !== "127.0.0.1" && HOST !== "localhost") throw new Error("仅支持本机访问");
const ROOT = join(import.meta.dir, "..");
const DB_PATH = preview
  ? join(ROOT, "data/preview/echonote.db")
  : (process.env.ECHONOTE_DB_PATH ?? join(ROOT, "data/echonote.db"));
const DIST_DIR = join(ROOT, preview ? "dist/preview" : "dist/client");

process.umask(0o077);
mkdirSync(dirname(DB_PATH), { recursive: true });
const actualPath = existsSync(DB_PATH)
  ? realpathSync(DB_PATH)
  : join(realpathSync(dirname(DB_PATH)), basename(DB_PATH));
const lock = new Database(actualPath + ".instance");
try {
  lock.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE");
} catch {
  throw new Error("资料库正在由另一个 EchoNote 进程使用。请先停止该实例或选择独立的数据库。");
}
let handler: ReturnType<typeof createApp>["app"]["fetch"] | undefined;

const server = Bun.serve({
  hostname: HOST,
  port: PORT,
  idleTimeout: 255,
  maxRequestBodySize: maxMediaBytes + 1,
  fetch: (req) => (handler ? handler(req) : new Response("Starting", { status: 503 })),
});

const store = new EchoNoteStore(actualPath);
const { app } = createApp({
  store,
  clientDistDir: DIST_DIR,
});
handler = app.fetch;
for (const event of ["SIGINT", "SIGTERM"] as const)
  process.once(event, () => {
    server.stop(true);
    store.close();
    lock.close();
    process.exit(0);
  });

console.log(`EchoNote server listening at http://${server.hostname}:${server.port}`);
