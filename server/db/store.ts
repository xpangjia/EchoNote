import { lstatSync, realpathSync, statSync, unlinkSync } from "node:fs";
import { videoExtensions } from "../../shared/local-media";
import { MediaImportError } from "../services/local-media";
import { basename, resolve } from "node:path";
import { toolVersions } from "../services/tool-versions";
import { createHash } from "node:crypto";
import { ENGINE_TASKS, sameService, type EngineTask } from "../../shared/engines";
import { acceptsLink } from "../../shared/platform-policy";
import { Database } from "bun:sqlite";
import { readSegments, transcriptCoverage } from "./transcript";
import { TranslationVersions } from "./translation-versions";
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import {
  assertStageTransition,
  canRecoverWithSubtitles,
  isUserMedia,
  maskApiKey,
  PLATFORM_REGISTRY,
  type AppSettings,
  type ArchiveFolder,
  type CredentialMode,
  type JobStage,
  type LibraryState,
  type MediaItemDetail,
  type MediaItemSummary,
  type ImportFailure,
  type ItemSource,
  type PublicAppSettings,
  type ResolverStrategyId,
  type SummaryPresetId,
  type SummaryVersion,
  type TargetLanguage,
  type TranscriptSegment,
  type TranscriptSource,
  type TranslationEntry,
  type TranslationRecord,
} from "../../shared/domain";

const DEFAULT_WHISPER_MODEL = join(homedir(), ".cache/whisper-cpp/ggml-large-v3-turbo-q5_0.bin");
const pendingTitle = "正在解析链接...";
const libraryOrder = "ORDER BY library_rank DESC, updated_at DESC, rowid DESC";

function missingTitle(title: string) {
  return !title.trim() || title === pendingTitle || title === "正在解析链接…";
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  asrProvider: "local_whisper",
  whisperModelPath: DEFAULT_WHISPER_MODEL,
  asrBaseUrl: "https://api.openai.com/v1",
  asrApiKey: "",
  asrModel: "gpt-4o-mini-transcribe",
  llmProvider: "ollama",
  llmBaseUrl: "http://127.0.0.1:11434/v1",
  llmApiKey: "",
  llmModel: "qwen2.5:7b",
  translationProvider: "inherit",
  translationBaseUrl: "",
  translationModel: "",
  translationApiKey: "",
  cookiesBrowser: "",
};

interface ItemRow {
  library_rank: number;
  folder_id: string | null;
  transcript_revision: number;
  id: string;
  platform: ItemSource;
  source_url: string;
  external_id: string | null;
  title: string;
  author: string;
  cover_url: string | null;
  duration_sec: number | null;
  audio_url: string | null;
  local_audio_path: string | null;
  local_video_ext: string | null;
  transcribed_sec: number | null;
  shownotes_html: string | null;
  source_language: string | null;
  transcript_source: TranscriptSource | null;
  resolver_strategy: ResolverStrategyId | null;
  stage: JobStage;
  progress_percent: number;
  progress_message: string;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export interface ImportOptions {
  summaryPreset: SummaryPresetId;
  summaryInstruction?: string;
  autoSummarize?: boolean;
  autoTranslate?: boolean;
  targetLang?: TargetLanguage;
  maxMinutes?: number;
}

export interface CreateItemInput {
  platform: ItemSource;
  importOptions?: ImportOptions;
  sourceUrl: string;
  externalId: string | null;
  title?: string;
}

export interface UpdateMetadataInput {
  title?: string;
  author?: string;
  coverUrl?: string | null;
  durationSec?: number | null;
  audioUrl?: string | null;
  localAudioPath?: string | null;
  shownotesHtml?: string | null;
  sourceLanguage?: string | null;
  transcriptSource?: TranscriptSource | null;
  resolverStrategy?: ResolverStrategyId | null;
}

export class SettingsConflict extends Error {}

export class EchoNoteStore {
  private readonly db: Database;
  private readonly versions: TranslationVersions;
  public readonly audioRoot: string;

  constructor(dbPath: string, audioRoot?: string) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.audioRoot = audioRoot ?? join(dirname(dbPath), "audio");
    mkdirSync(this.audioRoot, { recursive: true });
    this.db = new Database(dbPath, { create: true });
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.versions = new TranslationVersions(this.db);
    this.db.transaction(() => this.migrate())();
    this.recoverInterruptedJobs();
  }

  private recoverInterruptedJobs(): void {
    const now = new Date().toISOString();
    this.db
      .query(
        `
      UPDATE translations SET status='failed', error_message='服务重启中断翻译，已保存进度，可继续翻译。', updated_at=?
      WHERE status='running'
    `
      )
      .run(now);
    this.db
      .query(
        `UPDATE items
         SET stage = 'ready',
             progress_percent = 100,
             progress_message = '文稿已保存，文字任务因服务重启中断，可单独重试。',
             updated_at = ?
         WHERE stage = 'summarizing'
           AND (EXISTS (SELECT 1 FROM transcript_segments t WHERE t.item_id = items.id)
                OR EXISTS (SELECT 1 FROM summary_versions s WHERE s.item_id = items.id))`
      )
      .run(now);
    this.db
      .query(
        `UPDATE items
         SET stage = 'failed',
             error_code = 'SERVER_RESTARTED',
             error_message = '服务重启导致上次处理中断，点击重新运行即可继续。',
             progress_message = '服务重启中断，可点击重新运行',
             updated_at = ?
         WHERE stage IN ('queued', 'resolving', 'downloading', 'transcribing', 'summarizing')`
      )
      .run(now);
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS items (
        id TEXT PRIMARY KEY,
        platform TEXT NOT NULL,
        source_url TEXT NOT NULL,
        external_id TEXT,
        title TEXT NOT NULL,
        author TEXT NOT NULL DEFAULT '',
        cover_url TEXT,
        duration_sec INTEGER,
        audio_url TEXT,
        local_audio_path TEXT,
        shownotes_html TEXT,
        source_language TEXT,
        transcript_source TEXT,
        stage TEXT NOT NULL,
        progress_percent INTEGER NOT NULL DEFAULT 0,
        progress_message TEXT NOT NULL DEFAULT '',
        error_code TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_items_updated_at ON items(updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_items_source_url ON items(source_url);

      CREATE TABLE IF NOT EXISTS archive_folders (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL COLLATE NOCASE UNIQUE
      );

      CREATE TABLE IF NOT EXISTS import_failures (
        id INTEGER PRIMARY KEY,
        item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
        recorded_at TEXT NOT NULL,
        step TEXT NOT NULL,
        code TEXT NOT NULL,
        runtime TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_import_failures ON import_failures(item_id, id);

      CREATE TABLE IF NOT EXISTS transcript_segments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        start_ms INTEGER NOT NULL,
        end_ms INTEGER NOT NULL,
        text TEXT NOT NULL,
        UNIQUE(item_id, seq)
      );

      CREATE TABLE IF NOT EXISTS translations (
        id TEXT PRIMARY KEY,
        item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
        target_lang TEXT NOT NULL,
        status TEXT NOT NULL,
        model TEXT NOT NULL,
        completed_batches INTEGER NOT NULL DEFAULT 0,
        total_batches INTEGER NOT NULL DEFAULT 0,
        error_message TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(item_id, target_lang)
      );

      CREATE TABLE IF NOT EXISTS translation_entries (
        translation_id TEXT NOT NULL REFERENCES translations(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        start_ms INTEGER NOT NULL,
        end_ms INTEGER NOT NULL,
        source_text TEXT NOT NULL,
        translated_text TEXT NOT NULL,
        PRIMARY KEY(translation_id, seq)
      );

      CREATE TABLE IF NOT EXISTS summary_versions (
        id TEXT PRIMARY KEY,
        item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
        version_number INTEGER NOT NULL,
        preset TEXT NOT NULL,
        title TEXT NOT NULL,
        instruction TEXT NOT NULL,
        content TEXT NOT NULL,
        model TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(item_id, version_number)
      );

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    if (!this.db.query("SELECT 1 FROM pragma_table_info('import_failures') WHERE name='tools'").get())
      this.db.exec("ALTER TABLE import_failures ADD COLUMN tools TEXT");
    const cols = this.db.query(`PRAGMA table_info(items)`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === "library_rank")) {
      this.db.exec(
        "ALTER TABLE items ADD COLUMN library_rank INTEGER NOT NULL DEFAULT 0 CHECK (library_rank >= -1)"
      );
    }
    if (!cols.some((c) => c.name === "folder_id")) {
      this.db.exec("ALTER TABLE items ADD COLUMN folder_id TEXT REFERENCES archive_folders(id) ON DELETE SET NULL");
    }
    if (!cols.some((c) => c.name === "local_video_ext")) this.db.exec("ALTER TABLE items ADD COLUMN local_video_ext TEXT");
    if (!cols.some((c) => c.name === "transcribed_sec")) {
      this.db.exec("ALTER TABLE items ADD COLUMN transcribed_sec INTEGER;");
    }
    if (!cols.some((c) => c.name === "import_options")) {
      this.db.exec(`ALTER TABLE items ADD COLUMN import_options TEXT;`);
    }
    if (!cols.some((c) => c.name === "resolver_strategy")) {
      this.db.exec(`ALTER TABLE items ADD COLUMN resolver_strategy TEXT;`);
    }
    if (!cols.some((c) => c.name === "transcript_revision")) {
      this.db.exec(`
        ALTER TABLE items ADD COLUMN transcript_revision INTEGER NOT NULL DEFAULT 0;
        UPDATE items SET transcript_revision=1 WHERE EXISTS
          (SELECT 1 FROM transcript_segments WHERE item_id=items.id);
        ALTER TABLE summary_versions ADD COLUMN source_revision INTEGER;
        ALTER TABLE summary_versions ADD COLUMN source_segment_count INTEGER;
      `);
    }
    this.versions.migrate();
  }

  close(): void {
    this.session.clear();
    this.db.close();
  }

  createItem(input: CreateItemInput): MediaItemDetail {
    const id = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    const now = new Date().toISOString();
    const title = input.title?.trim() || pendingTitle;

    this.db
      .query(
        `INSERT INTO items (
          id, platform, source_url, external_id, title, stage, progress_percent, progress_message,
          created_at, updated_at, import_options
        ) VALUES (?, ?, ?, ?, ?, 'queued', 0, '准备解析链接...', ?, ?, ?)`
      )
      .run(
        id,
        input.platform,
        input.sourceUrl,
        input.externalId,
        title,
        now,
        now,
        input.importOptions ? JSON.stringify(input.importOptions) : null
      );

    const created = this.getItemDetail(id);
    if (!created) throw new Error("创建条目后读取失败");
    return created;
  }

  importLocalMedia(
    title: string, path: string, durationSec: number, video?: { path: string; ext: string }, attachTo?: string
  ): MediaItemDetail {
    let createdDir: string | undefined;
    const moved: string[] = [];
    try {
      return this.db.transaction(() => {
        const original = attachTo === undefined ? null : this.getItemDetail(attachTo);
        const conflict = () => new MediaImportError("RECOVERY_UNAVAILABLE", "这条笔记已更新，无法补入媒体。", 409);
        if (attachTo !== undefined && (
          !original || original.platform !== "wechat" || !canRecoverWithSubtitles(original) ||
          original.localAudioPath || original.localVideoBytes || !/^[a-zA-Z0-9_-]+$/.test(original.id)
        )) throw conflict();
        const { id } = original ?? this.createItem({ platform: "local_media", title, sourceUrl: "", externalId: null });
        const dir = join(this.audioRoot, id);
        if (original && lstatSync(dir, { throwIfNoEntry: false })) {
          if (!lstatSync(dir).isDirectory() || realpathSync(dir) !== join(realpathSync(this.audioRoot), id)) {
            throw conflict();
          }
        } else {
          mkdirSync(dir, { mode: 0o700 });
          createdDir = dir;
        }
        const move = (file: string, dest: string) => {
          if (lstatSync(dest, { throwIfNoEntry: false })) throw conflict();
          renameSync(file, dest);
          moved.push(dest);
        };
        const localAudioPath = join(dir, "audio.m4a");
        move(path, localAudioPath);
        if (video) {
          if (!videoExtensions.includes(video.ext)) throw conflict();
          move(video.path, join(dir, "original" + video.ext));
          this.db.query("UPDATE items SET local_video_ext=? WHERE id=?").run(video.ext, id);
        }
        this.transitionStage(id, "resolving", 0, "本机音轨已保存，准备转写");
        this.updateMetadata(id, { localAudioPath, durationSec, resolverStrategy: original ? "wechat_preview" : undefined });
        return this.getItemDetail(id)!;
      })();
    } catch (err) {
      if (createdDir) rmSync(createdDir, { recursive: true, force: true });
      else for (const file of moved) rmSync(file, { force: true });
      throw err;
    }
  }

  // Silence advances the checkpoint too. Commit both together so a restart cannot duplicate text.
  saveMediaChunk(id: string, segments: Omit<TranscriptSegment, "seq">[], endSec: number) {
    return this.db.transaction(() => {
      const saved = this.appendSegments(id, segments);
      this.db.query("UPDATE items SET transcribed_sec = ? WHERE id = ?").run(endSec, id);
      return saved;
    })();
  }

  importSubtitles(title: string, segments: TranscriptSegment[], sourceLanguage: string): MediaItemDetail {
    return this.db.transaction(() => {
      const { id } = this.createItem({ platform: "local", title, sourceUrl: "", externalId: null });
      return this.finishSubtitleImport(id, segments, sourceLanguage);
    })();
  }

  recoverSubtitles(
    id: string,
    title: string,
    segments: TranscriptSegment[],
    sourceLanguage: string
  ): MediaItemDetail | "missing" | "conflict" {
    return this.db.transaction(() => {
      const row = this.db.query("SELECT * FROM items WHERE id = ?").get(id) as ItemRow | null;
      if (!row) return "missing";
      if (!canRecoverWithSubtitles(this.toItemSummary(row))) return "conflict";
      return this.finishSubtitleImport(id, segments, sourceLanguage, {
        title: missingTitle(row.title) ? title : row.title,
        durationSec: row.duration_sec,
        resolverStrategy: "local_subtitle",
      });
    })();
  }

  private finishSubtitleImport(
    id: string,
    segments: TranscriptSegment[],
    sourceLanguage: string,
    metadata: Pick<UpdateMetadataInput, "title" | "durationSec" | "resolverStrategy"> = {}
  ) {
    this.transitionStage(id, "resolving", 0, "正在读取字幕");
    this.updateMetadata(id, {
      ...metadata,
      transcriptSource: "subtitle",
      sourceLanguage,
      durationSec:
        metadata.durationSec ?? Math.ceil(segments.reduce((end, row) => Math.max(end, row.endMs), 0) / 1000),
    });
    this.replaceSegments(id, segments);
    this.transitionStage(id, "ready", 100, "字幕已导入");
    return this.getItemDetail(id)!;
  }

  getImportOptions(id: string): ImportOptions | null {
    const row = this.db.query(`SELECT import_options FROM items WHERE id = ?`).get(id) as {
      import_options: string | null;
    } | null;
    return row?.import_options ? JSON.parse(row.import_options) : null;
  }

  listFolders(): ArchiveFolder[] {
    return this.db.query<ArchiveFolder, []>("SELECT id, name FROM archive_folders ORDER BY name").all();
  }

  createFolder(name: string, itemId?: string): ArchiveFolder | "duplicate" | null {
    return this.db.transaction(() => {
      if (itemId && !this.db.query("SELECT 1 FROM items WHERE id=?").get(itemId)) return null;
      const id = crypto.randomUUID();
      const created = this.db
        .query("INSERT INTO archive_folders(id, name) VALUES (?, ?) ON CONFLICT(name) DO NOTHING")
        .run(id, name);
      if (!created.changes) return "duplicate" as const;
      if (itemId) this.setLibraryState(itemId, "archived", id);
      return { id, name };
    })();
  }

  renameFolder(id: string, name: string): ArchiveFolder | "duplicate" | null {
    const updated = this.db.query("UPDATE OR IGNORE archive_folders SET name=? WHERE id=?").run(name, id);
    if (updated.changes) return { id, name };
    return this.db.query("SELECT 1 FROM archive_folders WHERE id=?").get(id) ? "duplicate" : null;
  }

  deleteFolder(id: string): boolean {
    return this.db.query("DELETE FROM archive_folders WHERE id=?").run(id).changes > 0;
  }

  setLibraryState(id: string, state: LibraryState, folderId?: string | null): MediaItemSummary | null {
    const row = this.db
      .query<ItemRow, [LibraryState, string, string | null, number]>(
        `UPDATE items SET library_rank = CASE
           WHEN ?1 = 'archived' THEN -1
           WHEN ?1 = 'active' THEN 0
           WHEN library_rank > 0 THEN library_rank
           ELSE (SELECT max(0, max(library_rank)) + 1 FROM items)
         END, folder_id = CASE
           WHEN ?1 <> 'archived' THEN NULL
           WHEN ?4 THEN folder_id
           ELSE ?3
         END WHERE id = ?2 AND (?3 IS NULL OR EXISTS (SELECT 1 FROM archive_folders WHERE id = ?3))
         RETURNING *`
      )
      .get(state, id, folderId ?? null, Number(folderId === undefined));
    return row ? this.toItemSummary(row) : null;
  }

  listItems(queryText?: string): MediaItemSummary[] {
    const q = queryText?.trim();
    const rows = q
      ? (this.db
          .query(
            `SELECT * FROM items
             WHERE instr(lower(title),lower(?1)) OR instr(lower(author),lower(?1))
             OR instr(lower(source_url),lower(?1))
             OR EXISTS (SELECT 1 FROM transcript_segments s WHERE s.item_id=items.id AND instr(lower(s.text),lower(?1)))
             OR EXISTS (SELECT 1 FROM summary_versions v WHERE v.item_id=items.id AND instr(lower(v.content),lower(?1)))
             OR EXISTS (
                SELECT 1 FROM translations t JOIN translation_versions v ON v.id=t.published_version_id,
                json_each(v.entries_json) e JOIN transcript_segments s ON s.item_id=t.item_id
                AND s.seq=e.value->>'seq' AND s.text=e.value->>'sourceText'
                AND s.start_ms=e.value->>'startMs' AND s.end_ms=e.value->>'endMs'
                WHERE t.item_id=items.id AND instr(lower(e.value->>'translatedText'),lower(?1))
             ) OR EXISTS (
                SELECT 1 FROM translations t JOIN translation_entries e ON e.translation_id=t.id
                JOIN transcript_segments s ON s.item_id=t.item_id AND s.seq=e.seq
                AND s.text=e.source_text AND s.start_ms=e.start_ms AND s.end_ms=e.end_ms
                WHERE t.item_id=items.id AND t.published_version_id IS NULL AND instr(lower(e.translated_text),lower(?1))
             )
             ${libraryOrder}`
          )
          .all(q) as ItemRow[])
      : (this.db.query(`SELECT * FROM items ${libraryOrder}`).all() as ItemRow[]);

    return rows.map((row) => this.toItemSummary(row));
  }

  ownsAudio(id: string, path: string) {
    if (
      !/^[a-zA-Z0-9_-]+$/.test(id) ||
      !/^(?:source|audio)\.(m4a|mp3|wav|aac|opus|webm|flac|ogg)$/.test(basename(path))
    )
      return false;
    try {
      return (
        statSync(path).isFile() &&
        realpathSync(path) === resolve(realpathSync(this.audioRoot), id, basename(path))
      );
    } catch {
      return false;
    }
  }

  private videoFile(id: string, ext: string | null) {
    if (!ext || !videoExtensions.includes(ext) || !/^[a-zA-Z0-9_-]+$/.test(id)) return;
    const filename = "original" + ext;
    const path = join(this.audioRoot, id, filename);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (info?.isFile() && info.nlink === 1 && realpathSync(path) === join(realpathSync(this.audioRoot), id, filename))
      return { path, size: info.size };
  }

  localVideo(id: string) {
    const row = this.db.query<{ local_video_ext: string | null }, [string]>(
      "SELECT local_video_ext FROM items WHERE id=?"
    ).get(id);
    return row && this.videoFile(id, row.local_video_ext);
  }

  clearVideoCopy(id: string) {
    const video = this.localVideo(id);
    if (!video) return false;
    unlinkSync(video.path);
    this.db.query("UPDATE items SET local_video_ext=NULL WHERE id=?").run(id);
    return true;
  }

  private canClearAudio(row: ItemRow) {
    if (
      isUserMedia({ platform: row.platform, resolverStrategy: row.resolver_strategy }) ||
      row.platform === "local" ||
      row.stage !== "ready" ||
      !row.local_audio_path ||
      !this.ownsAudio(row.id, row.local_audio_path)
    )
      return false;
    const end = this.db
      .query("SELECT max(end_ms) AS ms FROM transcript_segments WHERE item_id=?")
      .get(row.id) as { ms: number | null };
    return end.ms != null && (row.transcribed_sec ?? end.ms / 1000) >= (row.duration_sec ?? 0) - 1;
  }

  clearAudioCache(id: string) {
    const row = this.db.query("SELECT * FROM items WHERE id=?").get(id) as ItemRow | null;
    if (!row || !this.canClearAudio(row)) return false;
    unlinkSync(row.local_audio_path!);
    this.updateMetadata(id, { localAudioPath: null });
    return true;
  }

  getItemDetail(id: string): MediaItemDetail | null {
    const row = this.db.query(`SELECT * FROM items WHERE id = ?`).get(id) as ItemRow | null;
    if (!row) return null;

    const segments = readSegments(this.db, id);
    const translations = this.versions.list(id, row.transcript_revision, segments);
    const summaryRows = this.db
      .query(`SELECT * FROM summary_versions WHERE item_id = ? ORDER BY version_number DESC`)
      .all(id) as Array<{
      id: string;
      item_id: string;
      version_number: number;
      source_revision: number | null;
      source_segment_count: number | null;
      preset: SummaryPresetId;
      title: string;
      instruction: string;
      content: string;
      model: string;
      created_at: string;
    }>;

    const summaries: SummaryVersion[] = summaryRows.map((s) => ({
      id: s.id,
      itemId: s.item_id,
      versionNumber: s.version_number,
      sourceRevision: s.source_revision,
      sourceSegmentCount: s.source_segment_count,
      stale: s.source_revision !== row.transcript_revision || s.source_segment_count !== segments.length,
      preset: s.preset,
      title: s.title,
      instruction: s.instruction,
      content: s.content,
      model: s.model,
      createdAt: s.created_at,
    }));

    const base = this.toItemSummary(row);
    return {
      ...base,
      importFailures: this.db
        .query(
          `SELECT recorded_at AS recordedAt, step, code, runtime, tools FROM import_failures
         WHERE item_id = ? ORDER BY id DESC LIMIT 10`
        )
        .all(id) as ImportFailure[],
      audioUrl: row.audio_url,
      localVideoBytes: this.videoFile(id, row.local_video_ext)?.size,
      cachedAudioBytes: this.canClearAudio(row)
        ? statSync(row.local_audio_path!, { throwIfNoEntry: false })?.size
        : undefined,
      localAudioPath:
        row.local_audio_path && this.ownsAudio(id, row.local_audio_path) ? row.local_audio_path : null,
      transcribedSec: row.transcribed_sec,
      shownotesHtml: row.shownotes_html,
      transcriptRevision: row.transcript_revision,
      attachmentMaxMinutes: row.resolver_strategy === "wechat_preview" ? this.getImportOptions(id)?.maxMinutes : undefined,
      segments,
      translations,
      summaries,
    };
  }

  transitionStage(
    id: string,
    to: JobStage,
    progressPercent: number,
    progressMessage: string,
    error?: { code: string; message: string; step?: string } | null
  ): void {
    const current = this.db.query(`SELECT stage, platform FROM items WHERE id = ?`).get(id) as {
      stage: JobStage;
      platform: ItemSource;
    } | null;
    if (!current) throw new Error(`条目不存在: ${id}`);

    assertStageTransition(current.stage, to);

    const now = new Date().toISOString();
    const clamped = Math.max(0, Math.min(100, Math.round(progressPercent)));
    const errCode = error === undefined ? null : (error?.code ?? null);
    const errMsg = error === undefined ? null : (error?.message ?? null);
    if (to === "failed" && error) {
      const step =
        error.step ??
        (
          {
            resolving: "解析链接",
            downloading: "下载媒体",
            transcribing: "语音转写",
            queued: "排队",
            summarizing: "处理文字",
          } as Partial<Record<JobStage, string>>
        )[current.stage] ??
        "导入";
      this.db
        .query(
          `INSERT INTO import_failures (item_id,recorded_at,step,code,runtime,tools) VALUES (?,?,?,?,?,?)`
        )
        .run(
          id,
          now,
          step,
          error.code,
          Bun.version,
          toolVersions(step, current.platform, this.getSettings().asrProvider === "local_whisper")
        );
    }

    this.db
      .query(
        `UPDATE items
         SET stage = ?, progress_percent = ?, progress_message = ?, error_code = ?, error_message = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(to, clamped, progressMessage, errCode, errMsg, now, id);
  }

  updateProgress(id: string, progressPercent: number, progressMessage: string): void {
    const now = new Date().toISOString();
    const clamped = Math.max(0, Math.min(100, Math.round(progressPercent)));
    this.db
      .query(`UPDATE items SET progress_percent = ?, progress_message = ?, updated_at = ? WHERE id = ?`)
      .run(clamped, progressMessage, now, id);
  }

  updateMetadata(id: string, input: UpdateMetadataInput): void {
    const sets: string[] = [];
    const values: Array<string | number | null> = [];

    const mapping: Array<[keyof UpdateMetadataInput, string]> = [
      ["title", "title"],
      ["author", "author"],
      ["coverUrl", "cover_url"],
      ["durationSec", "duration_sec"],
      ["audioUrl", "audio_url"],
      ["localAudioPath", "local_audio_path"],
      ["shownotesHtml", "shownotes_html"],
      ["sourceLanguage", "source_language"],
      ["transcriptSource", "transcript_source"],
      ["resolverStrategy", "resolver_strategy"],
    ];

    for (const [key, col] of mapping) {
      if (input[key] !== undefined) {
        sets.push(`${col} = ?`);
        values.push(input[key] as string | number | null);
      }
    }

    if (sets.length === 0) return;
    sets.push("updated_at = ?");
    values.push(new Date().toISOString(), id);

    this.db.query(`UPDATE items SET ${sets.join(", ")} WHERE id = ?`).run(...values);
  }

  private advanceRevision(itemId: string): void {
    this.db
      .query(
        `
      UPDATE items SET updated_at = ?, transcript_revision=transcript_revision+1 WHERE id = ?
    `
      )
      .run(new Date().toISOString(), itemId);
  }

  replaceSegments(itemId: string, segments: TranscriptSegment[]): void {
    const tx = this.db.transaction(() => {
      const prior = readSegments(this.db, itemId);
      if (
        prior.length === segments.length &&
        prior.every((s, i) => {
          const next = segments[i];
          return (
            next &&
            next.seq === s.seq &&
            next.startMs === s.startMs &&
            next.endMs === s.endMs &&
            next.text === s.text
          );
        })
      )
        return;

      this.db.query(`DELETE FROM transcript_segments WHERE item_id = ?`).run(itemId);
      const insert = this.db.query(
        `INSERT INTO transcript_segments (item_id, seq, start_ms, end_ms, text) VALUES (?, ?, ?, ?, ?)`
      );
      for (const seg of segments) {
        insert.run(itemId, seg.seq, seg.startMs, seg.endMs, seg.text);
      }
      this.advanceRevision(itemId);
    });
    tx();
  }

  appendSegments(itemId: string, newSegments: Omit<TranscriptSegment, "seq">[]): TranscriptSegment[] {
    if (newSegments.length === 0) return [];
    const inserted: TranscriptSegment[] = [];
    const tx = this.db.transaction(() => {
      const maxRow = this.db
        .query(`SELECT COALESCE(MAX(seq), 0) AS max_seq FROM transcript_segments WHERE item_id = ?`)
        .get(itemId) as { max_seq: number };
      let seq = maxRow.max_seq;
      const insert = this.db.query(
        `INSERT INTO transcript_segments (item_id, seq, start_ms, end_ms, text) VALUES (?, ?, ?, ?, ?)`
      );
      for (const seg of newSegments) {
        seq += 1;
        insert.run(itemId, seq, seg.startMs, seg.endMs, seg.text);
        inserted.push({ seq, startMs: seg.startMs, endMs: seg.endMs, text: seg.text });
      }
      this.advanceRevision(itemId);
    });
    tx();
    return inserted;
  }

  createSummaryVersion(input: {
    itemId: string;
    preset: SummaryPresetId;
    title: string;
    instruction: string;
    content: string;
    model: string;
    sourceRevision?: number;
    sourceSegmentCount?: number;
  }): SummaryVersion {
    const current = transcriptCoverage(this.db, input.itemId);
    const sourceRevision = input.sourceRevision ?? current.revision;
    const sourceSegmentCount = input.sourceSegmentCount ?? current.count;
    const id = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    const now = new Date().toISOString();
    let versionNumber = 1;

    const tx = this.db.transaction(() => {
      const row = this.db
        .query(`SELECT COALESCE(MAX(version_number), 0) AS max_ver FROM summary_versions WHERE item_id = ?`)
        .get(input.itemId) as { max_ver: number };
      versionNumber = row.max_ver + 1;

      this.db
        .query(
          `INSERT INTO summary_versions (id, item_id, version_number, preset, title, instruction, content, model, created_at, source_revision, source_segment_count)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.itemId,
          versionNumber,
          input.preset,
          input.title,
          input.instruction,
          input.content,
          input.model,
          now,
          sourceRevision,
          sourceSegmentCount
        );
      this.db.query(`UPDATE items SET updated_at = ? WHERE id = ?`).run(now, input.itemId);
    });
    tx();

    return {
      id,
      itemId: input.itemId,
      versionNumber,
      sourceRevision,
      sourceSegmentCount,
      stale: sourceRevision !== current.revision || sourceSegmentCount !== current.count,
      preset: input.preset,
      title: input.title,
      instruction: input.instruction,
      content: input.content,
      model: input.model,
      createdAt: now,
    };
  }

  deleteSummaryVersion(itemId: string, summaryId: string): boolean {
    const res = this.db
      .query(`DELETE FROM summary_versions WHERE id = ? AND item_id = ?`)
      .run(summaryId, itemId);
    return res.changes > 0;
  }

  getTranslationVersion(itemId: string, targetLang: TargetLanguage, versionId: string) {
    return this.versions.readVersion(itemId, targetLang, versionId);
  }

  reusableTranslations(record: TranslationRecord, segments: TranscriptSegment[], model: string) {
    return this.versions.reusable(record, segments, model);
  }

  upsertTranslationStart(input: Parameters<TranslationVersions["start"]>[0]): string {
    return this.versions.start(input);
  }

  saveTranslationBatch(jobId: string, entries: TranslationEntry[], completedBatches: number): boolean {
    return this.versions.save(jobId, entries, completedBatches);
  }

  finishTranslation(jobId: string, status: "ready" | "failed", errorMessage?: string): boolean {
    return this.versions.finish(jobId, status, errorMessage);
  }

  deleteItem(id: string): boolean {
    const res = this.db.query(`DELETE FROM items WHERE id = ?`).run(id);
    if (res.changes > 0) {
      rmSync(join(this.audioRoot, id), { recursive: true, force: true });
      return true;
    }
    return false;
  }

  private readonly session = new Map<EngineTask, { binding: string; value: string }>();
  private updatingVault = false;

  private rawSettings(): Record<string, string> {
    const rows = this.db.query("SELECT key, value FROM app_settings").all() as Array<{
      key: string;
      value: string;
    }>;
    return Object.fromEntries(rows.map(({ key, value }) => [key, value]));
  }

  private binding(s: AppSettings, task: EngineTask) {
    const endpoint = s[`${task}BaseUrl`]?.trim().replace(/\/+$/, "");
    return createHash("sha256")
      .update(JSON.stringify([task, s[`${task}Provider`], endpoint]))
      .digest("hex");
  }

  getSettings(): AppSettings {
    return this.readSettings(this.rawSettings());
  }

  private readSettings(raw: Record<string, string>): AppSettings {
    const values = { ...DEFAULT_APP_SETTINGS };
    // Only known public fields may be read from the settings table.
    for (const k of Object.keys(values) as (keyof AppSettings)[]) {
      if (!k.endsWith("ApiKey") && raw[k] !== undefined) Object.assign(values, { [k]: raw[k] });
    }
    for (const task of ENGINE_TASKS) {
      const saved = this.session.get(task);
      const field = `${task}ApiKey` as const;
      values[field] =
        saved?.binding === this.binding(values, task)
          ? saved.value
          : raw[task + "Vault"]
            ? ""
            : (raw[field] ?? "");
    }
    return values;
  }

  private settingsRevision = crypto.randomUUID();
  getPublicSettings(): PublicAppSettings {
    const raw = this.rawSettings();
    const s = this.readSettings(raw);
    const { asrApiKey, llmApiKey, translationApiKey = "", ...publicFields } = s;
    const mode = (task: EngineTask): CredentialMode => {
      if (raw[task + "Vault"]) return s[`${task}ApiKey`] ? "system" : "locked";
      if (raw[task + "ApiKey"]) return "legacy";
      return s[`${task}ApiKey`] ? "session" : "none";
    };
    return {
      ...publicFields,
      revision: this.settingsRevision,
      credentials: { asr: mode("asr"), llm: mode("llm"), translation: mode("translation") },
      hasAsrApiKey: !!asrApiKey.trim(),
      asrApiKeyMasked: maskApiKey(asrApiKey),
      hasLlmApiKey: !!llmApiKey.trim(),
      llmApiKeyMasked: maskApiKey(llmApiKey),
      hasTranslationApiKey: !!translationApiKey.trim(),
      translationApiKeyMasked: maskApiKey(translationApiKey),
    };
  }

  settingsWith(patch: Partial<AppSettings>): AppSettings {
    return this.mergeSettings(this.getSettings(), patch);
  }

  private mergeSettings(current: AppSettings, patch: Partial<AppSettings>): AppSettings {
    const next = { ...current, ...patch };
    for (const task of ENGINE_TASKS) {
      const key = `${task}ApiKey` as const;
      next[key] = patch[key]?.trim() ?? (sameService(current, next, task) ? (current[key] ?? "") : "");
    }
    return next;
  }

  updateSettings(patch: Partial<AppSettings>): PublicAppSettings {
    if (this.updatingVault) throw new SettingsConflict("系统凭据操作尚未结束，请稍后保存。");
    const raw = this.rawSettings();
    const current = this.readSettings(raw);
    const merged = this.mergeSettings(current, patch);
    const changed = ENGINE_TASKS.filter(
      (task) => !sameService(current, merged, task) || patch[`${task}ApiKey`] !== undefined
    );
    for (const task of changed) {
      if (raw[task + "Vault"]) {
        const label = { asr: "语音", llm: "文字", translation: "翻译" }[task];
        throw new SettingsConflict("请先在" + label + "设置中移除系统保存的密钥，再更换连接或密钥。");
      }
    }
    this.db.transaction(() => {
      const stmt = this.db.query("INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)");
      for (const k of Object.keys(DEFAULT_APP_SETTINGS) as (keyof AppSettings)[]) {
        if (!k.endsWith("ApiKey")) stmt.run(k, String(merged[k] ?? ""));
      }
      for (const task of changed)
        this.db.query("DELETE FROM app_settings WHERE key = ?").run(task + "ApiKey");
    })();
    for (const task of changed) {
      const value = merged[`${task}ApiKey`];
      if (value) this.session.set(task, { binding: this.binding(merged, task), value });
      else this.session.delete(task);
    }
    this.settingsRevision = crypto.randomUUID();
    return this.getPublicSettings();
  }

  // Access the OS vault only on explicit request. Restarting leaves saved credentials locked.
  async changeCredential(
    task: EngineTask,
    action: "remember" | "unlock" | "forget",
    vault = Bun.secrets
  ): Promise<PublicAppSettings> {
    if (this.updatingVault) throw new Error("已有凭据操作正在进行。");
    const raw = this.rawSettings();
    const s = this.readSettings(raw);
    const binding = this.binding(s, task);
    const key = `${task}ApiKey` as const;
    const ref = task + "Vault";
    const saved = raw[ref];
    const refId = saved || crypto.randomUUID();
    const entry = { service: "EchoNote", name: binding + "." + refId };
    this.updatingVault = true;
    try {
      if (action === "forget") {
        if (saved) await vault.delete(entry);
        this.db.query("DELETE FROM app_settings WHERE key IN (?, ?)").run(ref, key);
        this.session.delete(task);
      } else if (action === "unlock") {
        const value = saved && (await vault.get(entry));
        if (!value) throw new Error();
        this.session.set(task, { binding, value });
      } else {
        const value = s[key];
        if (saved || !value) throw new Error();
        await vault.set({ ...entry, value });
        try {
          this.db.transaction(() => {
            this.db.query("INSERT INTO app_settings (key, value) VALUES (?, ?)").run(ref, refId);
            this.db.query("DELETE FROM app_settings WHERE key = ?").run(key);
          })();
        } catch (err) {
          await vault.delete(entry);
          throw err;
        }
        this.session.set(task, { binding, value });
      }
      this.settingsRevision = crypto.randomUUID();
      return this.getPublicSettings();
    } catch {
      throw new Error("系统凭据操作失败。请检查系统密钥库与授权，或仅在本次会话中使用密钥。");
    } finally {
      this.updatingVault = false;
    }
  }

  private toItemSummary(row: ItemRow): MediaItemSummary {
    const segCount = (
      this.db.query(`SELECT COUNT(*) AS cnt FROM transcript_segments WHERE item_id = ?`).get(row.id) as {
        cnt: number;
      }
    ).cnt;

    const sumCount = (
      this.db.query(`SELECT COUNT(*) AS cnt FROM summary_versions WHERE item_id = ?`).get(row.id) as {
        cnt: number;
      }
    ).cnt;

    const trRows = this.db
      .query(
        `
        SELECT target_lang FROM translations t JOIN translation_versions v ON v.id=t.published_version_id
        WHERE t.item_id=? AND v.source_revision=? AND v.segment_count=?
      `
      )
      .all(row.id, row.transcript_revision, segCount) as Array<{ target_lang: TargetLanguage }>;

    return {
      id: row.id,
      libraryState: row.library_rank > 0 ? "pinned" : row.library_rank === -1 ? "archived" : "active",
      folderId: row.folder_id,
      platform: row.platform,
      sourceUrl: row.source_url,
      externalId: row.external_id,
      title:
        (row.stage === "failed" || row.stage === "cancelled") && missingTitle(row.title)
          ? `${PLATFORM_REGISTRY[row.platform].label} · ${row.external_id || row.id.slice(0, 8)}`
          : row.title,
      author: row.author,
      coverUrl: row.cover_url,
      durationSec: row.duration_sec,
      sourceLanguage: row.source_language,
      transcriptSource: row.transcript_source,
      resolverStrategy: row.resolver_strategy ?? null,
      stage: row.stage,
      progressPercent: row.progress_percent,
      progressMessage: row.progress_message,
      errorCode: row.error_code,
      errorMessage: row.error_message,
      segmentCount: segCount,
      summaryCount: sumCount,
      translationLangs: trRows.map((r) => r.target_lang),
      hasAudio: Boolean(
        (row.local_audio_path && this.ownsAudio(row.id, row.local_audio_path)) ||
          (row.audio_url && acceptsLink(row.platform))
      ),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
