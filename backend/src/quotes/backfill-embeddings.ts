/**
 * 임베딩 버전을 바꿀 때 배포 전에 새 버전 코드로 실행한다 (ERD 3.15 버전 바꾸기 1단계).
 *
 *   pnpm --filter backend db:backfill-embeddings
 *
 * 출력 이력 전체와 열린 견적(DRAFT·QUOTED·IN_REVIEW) 품목의 메시를 활성 버전 벡터로 채운다.
 * 활성 버전이 없거나 하나라도 채우지 못하면 종료 코드 1 (배포 점검에서 멈추도록)
 */
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from '../db/schema';
import {
  coverageWarning,
  embedHistory,
  embedOpenQuoteMeshes,
  historyCoverage,
  type EmbedResult,
} from './history-embedding';
import {
  createShapeEmbeddingProvider,
  QuoteRagService,
} from './quote-rag.service';

const summary = (what: string, r: EmbedResult) =>
  `${what}: 저장 ${r.embedded}, 실패 ${r.failed}, 못 한 것 ${r.left}`;

/** 출력할 줄과 종료 코드. 결과가 null이면 활성 버전이 없어 아무것도 하지 않은 것 */
export function backfillReport(
  history: EmbedResult | null,
  meshes: EmbedResult | null,
  warning: string | null,
): { lines: string[]; exitCode: 0 | 1 } {
  const lines =
    history && meshes
      ? [summary('출력 이력', history), summary('열린 견적 메시', meshes)]
      : ['활성 임베딩 버전이 없음 (AI 제공자 연결 전). 아무것도 하지 않음'];
  if (warning) lines.push(warning);
  const done =
    history &&
    meshes &&
    !warning &&
    [history, meshes].every((r) => !r.failed && !r.left);
  return { lines, exitCode: done ? 0 : 1 };
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('사용법: DATABASE_URL=... db:backfill-embeddings');
    process.exitCode = 2;
    return;
  }
  const pool = new Pool({ connectionString: url });
  try {
    const db = drizzle(pool, { schema, casing: 'snake_case' });
    const rag = new QuoteRagService(db, createShapeEmbeddingProvider());
    const history = await embedHistory(db, rag);
    const meshes = await embedOpenQuoteMeshes(db, rag);
    const version = rag.activeVersion;
    const report = backfillReport(
      history,
      meshes,
      coverageWarning(await historyCoverage(db, version), version),
    );
    (report.exitCode ? console.error : console.log)(report.lines.join('\n'));
    process.exitCode = report.exitCode;
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  void main();
}
