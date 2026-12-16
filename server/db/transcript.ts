import type { Database } from "bun:sqlite";
import type { TranscriptSegment } from "../../shared/domain";

export function readSegments(db: Database, itemId: string) {
  return db
    .query(
      `
    SELECT seq, start_ms AS startMs, end_ms AS endMs, text
    FROM transcript_segments WHERE item_id = ? ORDER BY seq
  `
    )
    .all(itemId) as TranscriptSegment[];
}

export function transcriptCoverage(db: Database, itemId: string) {
  const result = db
    .query(
      `
    SELECT transcript_revision AS revision,
      (SELECT count(*) FROM transcript_segments WHERE item_id=items.id) AS count
    FROM items WHERE id=?
  `
    )
    .get(itemId) as { revision: number; count: number } | null;
  if (!result) throw new Error("条目不存在");
  return result;
}
