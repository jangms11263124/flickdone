import { DatabaseSync } from 'node:sqlite';
import { AppError, type Draft } from './contracts.js';

export function mask(value: string | null | undefined): string {
  return (value ?? '')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[EMAIL]')
    .replace(/(?:\+82[- .]?)?0?1[016789][- .]?\d{3,4}[- .]?\d{4}/g, '[PHONE]')
    .replace(/https?:\/\/[^\s"<>]+/g, '[URL]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [MASKED]');
}
export class Store {
  db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS drafts(quote_no TEXT PRIMARY KEY, version INTEGER NOT NULL, snapshot TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sequences(day TEXT PRIMARY KEY, value INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS ai_call_logs(id INTEGER PRIMARY KEY, quote_no TEXT NOT NULL, kind TEXT NOT NULL,
        round INTEGER, attempt_no INTEGER, prompt_version TEXT, model TEXT, latency_ms INTEGER,
        input_text TEXT, raw_output TEXT, schema_valid INTEGER, error_code TEXT, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS option_events(id INTEGER PRIMARY KEY, quote_no TEXT, draft_version INTEGER, source TEXT, created_at TEXT);`);
  }
  nextNo(day: string): string {
    const row = this.db
      .prepare(
        'INSERT INTO sequences(day,value) VALUES (?,1) ON CONFLICT(day) DO UPDATE SET value=value+1 RETURNING value',
      )
      .get(day) as { value: number };
    return `Q-${day}-${String(row.value).padStart(4, '0')}`;
  }
  insert(draft: Draft): void {
    this.db
      .prepare('INSERT INTO drafts VALUES (?,?,?)')
      .run(draft.quoteNo, draft.draftVersion, JSON.stringify(draft));
  }
  get(quoteNo: string): Draft {
    const row = this.db
      .prepare('SELECT snapshot FROM drafts WHERE quote_no=?')
      .get(quoteNo) as { snapshot: string } | undefined;
    if (!row)
      throw new AppError(404, 'NOT_FOUND', '견적 초안을 찾을 수 없습니다.');
    const draft = JSON.parse(row.snapshot) as Draft;
    // Older local snapshots predate the current-issue list.
    draft.issues ??= [];
    draft.conflicts ??= [];
    draft.unboundCandidates ??= [];
    return draft;
  }
  save(draft: Draft, expectedVersion: number, source: string): Draft {
    draft.draftVersion = expectedVersion + 1;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = this.db
        .prepare(
          'UPDATE drafts SET version=?,snapshot=? WHERE quote_no=? AND version=?',
        )
        .run(
          draft.draftVersion,
          JSON.stringify(draft),
          draft.quoteNo,
          expectedVersion,
        );
      if (result.changes !== 1)
        throw new AppError(
          409,
          'DRAFT_VERSION_CHANGED',
          '초안이 변경됐습니다. 최신 내용을 확인해주세요.',
        );
      this.db
        .prepare(
          'INSERT INTO option_events(quote_no,draft_version,source,created_at) VALUES (?,?,?,?)',
        )
        .run(
          draft.quoteNo,
          draft.draftVersion,
          source,
          new Date().toISOString(),
        );
      this.db.exec('COMMIT');
      return draft;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  log(input: {
    quoteNo: string;
    kind: string;
    round: number;
    attempt: number;
    promptVersion: string;
    model: string;
    latencyMs: number;
    inputText: string;
    output: string;
    valid: boolean;
    error?: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO ai_call_logs(quote_no,kind,round,attempt_no,prompt_version,model,latency_ms,input_text,raw_output,schema_valid,error_code,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        input.quoteNo,
        input.kind,
        input.round,
        input.attempt,
        input.promptVersion,
        input.model,
        input.latencyMs,
        mask(input.inputText),
        mask(input.output),
        Number(input.valid),
        input.error ?? null,
        new Date().toISOString(),
      );
  }
  close(): void {
    this.db.close();
  }
}
