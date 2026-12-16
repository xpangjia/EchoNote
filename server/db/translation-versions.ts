import type { Database } from "bun:sqlite";
import { readSegments, transcriptCoverage } from "./transcript";
import type {
  TargetLanguage,
  TranscriptSegment,
  TranslationEntry,
  TranslationRecord,
  TranslationVersionInfo,
} from "../../shared/domain";

type Slot = {
  id: string;
  item_id: string;
  target_lang: TargetLanguage;
  status: TranslationRecord["status"];
  model: string;
  completed_batches: number;
  total_batches: number;
  error_message: string | null;
  created_at: string;
  updated_at: string;
  job_id: string | null;
  source_revision: number | null;
  published_version_id: string | null;
};

type StartInput = {
  itemId: string;
  targetLang: TargetLanguage;
  model: string;
  totalBatches: number;
  reuse?: TranslationEntry[];
};

const versionFields = `v.id, v.model, v.source_revision AS sourceRevision,
  v.segment_count AS segmentCount, v.created_at AS createdAt`;

function matchingEntries(segments: TranscriptSegment[], entries: TranslationEntry[]) {
  const source = new Map(segments.map((s) => [s.seq, s]));
  return entries.filter((entry) => {
    const segment = source.get(entry.seq);
    return (
      segment &&
      segment.startMs === entry.startMs &&
      segment.endMs === entry.endMs &&
      segment.text === entry.sourceText &&
      entry.translatedText.trim()
    );
  });
}

// One mutable attempt per language. Readers prefer the immutable published snapshot.
// Every writer must own the current job_id, including when reporting failure.
export class TranslationVersions {
  constructor(private readonly db: Database) {}

  migrate(): void {
    const cols = this.db.query("PRAGMA table_info(translations)").all() as { name: string }[];
    if (cols.some((col) => col.name === "job_id")) return;
    this.db.exec(`
      ALTER TABLE translations ADD COLUMN job_id TEXT;
      ALTER TABLE translations ADD COLUMN source_revision INTEGER;
      ALTER TABLE translations ADD COLUMN published_version_id TEXT;
      CREATE UNIQUE INDEX idx_translation_job ON translations(job_id);
      ALTER TABLE translation_entries ADD COLUMN model TEXT;
      CREATE TABLE translation_versions (
        id TEXT PRIMARY KEY,
        translation_id TEXT NOT NULL REFERENCES translations(id) ON DELETE CASCADE,
        model TEXT NOT NULL,
        source_revision INTEGER,
        segment_count INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        entries_json TEXT NOT NULL
      );
      CREATE INDEX idx_translation_versions ON translation_versions(translation_id);
    `);

    // Old platform alignment used source text to fill gaps. Keep the legacy rows
    // intact but exclude those placeholders from snapshots and subsequent reuse.
    const legacy = this.db.query("SELECT * FROM translations WHERE status = 'ready'").all() as Slot[];
    for (const slot of legacy) {
      const entries = this.draft(slot.id);
      const segments = readSegments(this.db, slot.item_id);
      const complete = this.complete(segments, entries);
      const revision = complete ? transcriptCoverage(this.db, slot.item_id).revision : null;
      if (!complete && slot.model === "官方自带字幕") {
        this.db
          .query("UPDATE translations SET status='failed', error_message=? WHERE id=?")
          .run("平台字幕未覆盖全部段落，可补译缺失段落。", slot.id);
        continue;
      }
      if (entries.length) this.publish(slot, slot.id, revision, entries, slot.updated_at);
    }
  }

  private complete(segments: TranscriptSegment[], entries: TranslationEntry[]): boolean {
    return (
      segments.length > 0 &&
      segments.length === entries.length &&
      matchingEntries(segments, entries).length === segments.length
    );
  }

  private draft(id: string): TranslationEntry[] {
    return this.db
      .query(
        `
      SELECT seq, start_ms AS startMs, end_ms AS endMs, source_text AS sourceText,
        translated_text AS translatedText, coalesce(e.model, t.model) AS model
      FROM translation_entries e JOIN translations t ON t.id=e.translation_id
      WHERE e.translation_id=? AND trim(translated_text) <> ''
        AND (coalesce(e.model, t.model) <> '官方自带字幕' OR source_text <> translated_text)
      ORDER BY seq
    `
      )
      .all(id) as TranslationEntry[];
  }

  readVersion(itemId: string, lang: TargetLanguage, versionId: string) {
    const row = this.db
      .query(
        `
      SELECT ${versionFields}, v.entries_json FROM translation_versions v
      JOIN translations t ON t.id = v.translation_id
      WHERE t.item_id=? AND t.target_lang=? AND v.id=?
    `
      )
      .get(itemId, lang, versionId) as (TranslationVersionInfo & { entries_json: string }) | null;
    if (!row) return null;
    const { entries_json, ...metadata } = row;
    return { ...metadata, entries: JSON.parse(entries_json) as TranslationEntry[] };
  }

  list(itemId: string, revision: number, segments: TranscriptSegment[]): TranslationRecord[] {
    const slots = this.db
      .query("SELECT * FROM translations WHERE item_id=? ORDER BY updated_at DESC")
      .all(itemId) as Slot[];
    return slots.map((slot) => {
      const history = this.db
        .query(
          `
        SELECT ${versionFields} FROM translation_versions v WHERE translation_id=? ORDER BY v.rowid DESC
      `
        )
        .all(slot.id) as TranslationVersionInfo[];
      const published = slot.published_version_id
        ? this.readVersion(itemId, slot.target_lang, slot.published_version_id)
        : null;
      const entries = matchingEntries(segments, published?.entries ?? this.draft(slot.id));
      const sourceRevision = published ? published.sourceRevision : slot.source_revision;
      return {
        id: slot.id,
        itemId,
        targetLang: slot.target_lang,
        status: slot.status,
        model: published?.model ?? slot.model,
        completedBatches: slot.completed_batches,
        totalBatches: slot.total_batches,
        errorMessage: slot.error_message,
        createdAt: slot.created_at,
        updatedAt: slot.updated_at,
        jobId: slot.job_id,
        publishedVersionId: slot.published_version_id,
        history,
        sourceRevision,
        stale: !published || sourceRevision !== revision || entries.length !== segments.length,
        entries,
      };
    });
  }

  reusable(record: TranslationRecord, segments: TranscriptSegment[], model: string) {
    const reused = new Map<number, TranslationEntry>();
    if (record.stale) {
      for (const entry of record.entries) reused.set(entry.seq, entry);
    }
    if (record.status === "failed") {
      for (const entry of matchingEntries(segments, this.draft(record.id))) {
        if (entry.model === model || entry.model === "官方自带字幕") reused.set(entry.seq, entry);
      }
    }
    return [...reused.values()];
  }

  start(input: StartInput): string {
    return this.db.transaction(() => {
      const now = new Date().toISOString();
      const job = crypto.randomUUID();
      const { revision } = transcriptCoverage(this.db, input.itemId);
      const slot = this.db
        .query(
          `
        INSERT INTO translations (id, item_id, target_lang, status, model, completed_batches, total_batches,
          created_at, updated_at, job_id, source_revision)
        VALUES (?, ?, ?, 'running', ?, 0, ?, ?, ?, ?, ?)
        ON CONFLICT (item_id, target_lang) DO UPDATE SET
          status='running', model=excluded.model, completed_batches=0, total_batches=excluded.total_batches,
          updated_at=excluded.updated_at, job_id=excluded.job_id, source_revision=excluded.source_revision,
          error_message=NULL
        RETURNING id
      `
        )
        .get(
          job,
          input.itemId,
          input.targetLang,
          input.model,
          input.totalBatches,
          now,
          now,
          job,
          revision
        ) as { id: string };
      this.db.query("DELETE FROM translation_entries WHERE translation_id=?").run(slot.id);
      if (input.reuse?.length) this.save(job, input.reuse, 0);
      return job;
    })();
  }

  save(job: string, entries: TranslationEntry[], completedBatches: number): boolean {
    return this.db.transaction(() => {
      const slot = this.db
        .query(
          `
        UPDATE translations SET completed_batches=?, updated_at=?
        WHERE job_id=? AND status='running' RETURNING id, model
      `
        )
        .get(completedBatches, new Date().toISOString(), job) as { id: string; model: string } | null;
      if (!slot) return false;
      const insert = this.db.query(`
        INSERT OR REPLACE INTO translation_entries
          (translation_id, seq, start_ms, end_ms, source_text, translated_text, model)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const e of entries) {
        insert.run(slot.id, e.seq, e.startMs, e.endMs, e.sourceText, e.translatedText, e.model ?? slot.model);
      }
      return true;
    })();
  }

  private publish(
    slot: Slot,
    versionId: string,
    revision: number | null,
    entries: TranslationEntry[],
    now: string
  ) {
    this.db
      .query(
        `
      INSERT INTO translation_versions
        (id, translation_id, model, source_revision, segment_count, created_at, entries_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `
      )
      .run(versionId, slot.id, slot.model, revision, entries.length, now, JSON.stringify(entries));
    this.db.query("UPDATE translations SET published_version_id=? WHERE id=?").run(versionId, slot.id);
  }

  finish(job: string, status: "ready" | "failed", errorMessage?: string): boolean {
    return this.db.transaction(() => {
      const slot = this.db
        .query("SELECT * FROM translations WHERE job_id=? AND status='running'")
        .get(job) as Slot | null;
      if (!slot) return false;
      const now = new Date().toISOString();
      let error = status === "failed" ? (errorMessage ?? "已停止翻译，可重试。") : null;
      if (status === "ready") {
        const { revision } = transcriptCoverage(this.db, slot.item_id);
        const segments = readSegments(this.db, slot.item_id);
        const entries = this.draft(slot.id);
        if (slot.source_revision !== revision) {
          error = "原文已更新，请补译变动的段落。";
        } else if (!this.complete(segments, entries)) {
          error =
            slot.model === "官方自带字幕"
              ? "平台字幕未覆盖全部段落，可补译缺失段落。"
              : "译文未完整匹配原文，请补译缺失段落。";
        } else {
          this.publish(slot, job, revision, entries, now);
        }
      }
      this.db
        .query("UPDATE translations SET status=?, error_message=?, updated_at=? WHERE job_id=?")
        .run(error ? "failed" : status, error, now, job);
      return status === "failed" || !error;
    })();
  }
}
