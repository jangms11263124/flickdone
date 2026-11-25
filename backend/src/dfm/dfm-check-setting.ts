import { eq } from 'drizzle-orm';
import type { Tx } from '../common/idempotency.service';
import type { Db } from '../db/drizzle.module';
import { masterModeSettings } from '../db/schema';
import type { DfmEvaluationOptions } from './measurement-status.schema';

/**
 * 관리자 마스터 모드의 DFM 검증 스위치 (master_mode_settings.dfm_check_enabled). 설정 행이 없으면 켜짐.
 * 견적 계산 · 조정 화면 · 전시 견적이 같은 값으로 판정하도록 판정 직전에 읽는다
 */
export async function dfmEvaluationOptions(
  db: Db | Tx,
): Promise<DfmEvaluationOptions> {
  const [row] = await db
    .select({ enabled: masterModeSettings.dfmCheckEnabled })
    .from(masterModeSettings)
    .where(eq(masterModeSettings.id, 1));
  return { dfmCheckEnabled: row?.enabled ?? true };
}
