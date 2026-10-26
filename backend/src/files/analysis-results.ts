import { and, desc, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/drizzle.module';
import { analysisJobs, meshAnalyses } from '../db/schema';

/**
 * 파일의 성공 분석 결과(작업 + 측정값), 최근 순. "최근"은 작업 완료 시각 기준 (ERD 3.6).
 * 분석 조회·다운로드 미리보기·견적이 모두 이 기준을 쓴다. 계산 가능 여부는 file-analysis.ts의 computableOf
 */
export function successfulResults(db: Pick<Db, 'select'>, fileId: string) {
  return db
    .select({ job: analysisJobs, mesh: meshAnalyses })
    .from(analysisJobs)
    .innerJoin(meshAnalyses, eq(meshAnalyses.id, analysisJobs.meshAnalysisId))
    .where(
      and(
        eq(analysisJobs.fileId, fileId),
        eq(analysisJobs.status, 'SUCCEEDED'),
      ),
    )
    .orderBy(
      sql`${analysisJobs.finishedAt} DESC NULLS LAST`,
      desc(analysisJobs.id),
    );
}
