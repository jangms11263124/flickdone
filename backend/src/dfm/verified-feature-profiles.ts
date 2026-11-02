import type { VerifiedFeatureProfile } from './measurement-status.schema';

/**
 * 미세 피처 부재(`NONE_DETECTED`)를 MIN_FEATURE PASS로 인정하는 승인 프로파일 (docs/api.md 12.1, 결정 DFM-09).
 * 승인 = 이 목록을 바꾸는 MR 리뷰. AI 검증 근거는 validationRef에 적는다.
 * analyzerVersion·settingsHash는 BE 요청 값(files/analysis-request.ts)을 문자열 그대로 적는다
 * → 통합 버전·설정을 바꾸면 시험이 실패해 다시 승인하게 한다. AI 내부 버전·해시(`feature-0.2.2` 등)는 넣지 않는다.
 * profileId·method는 `-provisional` 없이 고정한 값. 지금은 승인된 프로파일이 없다
 */
export const VERIFIED_FEATURE_PROFILES: readonly VerifiedFeatureProfile[] = [];
