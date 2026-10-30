/**
 * 더미 출력 이력을 print_history에 넣는다 (ERD 3장, 정의서 F2-05).
 *
 *   pnpm --filter backend db:import-history -- <더미 데이터 폴더>
 *
 * 폴더의 print_history_dummy.csv·shapes_metadata.csv를 읽는다. 같은 history_no는 바뀐 칸만 고치고,
 * 특징값이 바뀐 행은 벡터를 지워 다시 만들게 한다. 파일에 없는 이력은 지우지 않는다. 전부 한 트랜잭션.
 * 벡터는 서버의 매일 복구나 db:backfill-embeddings가 만든다
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import type { Tx } from '../../common/idempotency.service';
import { uuidv7 } from '../../common/uuid';
import {
  coverageWarning,
  historyCoverage,
} from '../../quotes/history-embedding';
import { createShapeEmbeddingProvider } from '../../quotes/quote-rag.service';
import * as schema from '../schema';
import {
  buildHistoryRows,
  HistoryFileError,
  type HistoryRow,
} from './history-file';

const { printHistory } = schema;
const BATCH = 1000; // 문장당 바인드 변수 상한(65535) 아래로

/** 갱신할 칸 → DB 칸 이름 (excluded.<칸>으로 새 값을 읽는다) */
const COLUMNS = {
  printedDate: 'printed_date',
  shapeRef: 'shape_ref',
  materialCode: 'material_code',
  layerHeightMm: 'layer_height_mm',
  quantity: 'quantity',
  predictedPrintSeconds: 'predicted_print_seconds',
  actualPrintSeconds: 'actual_print_seconds',
  predictedMaterialMm3: 'predicted_material_mm3',
  actualMaterialMm3: 'actual_material_mm3',
  defect: 'defect',
  defectType: 'defect_type',
  reprinted: 'reprinted',
  features: 'features',
} as const;
const names = Object.values(COLUMNS);
const list = (prefix: string) =>
  sql.raw(names.map((n) => `${prefix}.${n}`).join(', '));
// 특징값이 바뀌면 벡터를 지운다 (같은 jsonb면 키 순서·1.0과 1 차이는 같다고 본다)
const featuresChanged = sql`print_history.features IS DISTINCT FROM excluded.features`;

export async function importHistory(tx: Tx, rows: readonly HistoryRow[]) {
  let inserted = 0;
  let updated = 0;
  for (let i = 0; i < rows.length; i += BATCH) {
    const written = await tx
      .insert(printHistory)
      .values(rows.slice(i, i + BATCH).map((r) => ({ id: uuidv7(), ...r })))
      .onConflictDoUpdate({
        target: printHistory.historyNo,
        set: {
          ...Object.fromEntries(
            Object.entries(COLUMNS).map(([key, name]) => [
              key,
              sql.raw(`excluded.${name}`),
            ]),
          ),
          embedding: sql`CASE WHEN ${featuresChanged} THEN NULL ELSE print_history.embedding END`,
          embeddingVersion: sql`CASE WHEN ${featuresChanged} THEN NULL ELSE print_history.embedding_version END`,
        },
        setWhere: sql`(${list('print_history')}) IS DISTINCT FROM (${list('excluded')})`,
      })
      .returning({ inserted: sql<boolean>`(xmax = 0)` });
    inserted += written.filter((w) => w.inserted).length;
    updated += written.filter((w) => !w.inserted).length;
  }
  // 파일의 이력 번호는 서로 달라(검사함) 넣은 뒤 전체에서 빼면 파일에 없는 이력 수
  const [all] = await tx
    .select({ count: sql<number>`count(*)`.mapWith(Number) })
    .from(printHistory);
  return {
    inserted,
    updated,
    unchanged: rows.length - inserted - updated,
    untouched: (all?.count ?? 0) - rows.length,
  };
}

async function main(): Promise<void> {
  const dir = process.argv.slice(2).find((a) => a !== '--'); // pnpm이 '--'를 그대로 넘기는 경우
  const url = process.env.DATABASE_URL;
  if (!dir || !url) {
    console.error('사용법: db:import-history -- <더미 데이터 폴더>');
    process.exitCode = 2;
    return;
  }
  let rows: HistoryRow[];
  try {
    rows = buildHistoryRows(
      readFileSync(join(dir, 'print_history_dummy.csv'), 'utf-8'),
      readFileSync(join(dir, 'shapes_metadata.csv'), 'utf-8'),
    );
  } catch (error) {
    if (!(error instanceof HistoryFileError)) throw error;
    const { problems } = error;
    console.error(
      [
        `가져오지 않음 (문제 ${problems.length}건):`,
        ...problems.slice(0, 20),
        ...(problems.length > 20 ? [`… 외 ${problems.length - 20}건`] : []),
      ].join('\n'),
    );
    process.exitCode = 1;
    return;
  }
  const pool = new Pool({ connectionString: url });
  try {
    const db = drizzle(pool, { schema, casing: 'snake_case' });
    const r = await db.transaction((tx) => importHistory(tx, rows));
    console.log(
      `출력 이력: 추가 ${r.inserted}, 변경 ${r.updated}, 그대로 ${r.unchanged}. 파일에 없는 이력 ${r.untouched}건은 그대로 둠`,
    );
    const version = createShapeEmbeddingProvider().embeddingVersion;
    const coverage = await historyCoverage(db, version);
    console.log(
      coverageWarning(coverage, version) ??
        `활성 버전(${version}) 벡터: ${coverage.active}/${coverage.total}건`,
    );
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  void main();
}
