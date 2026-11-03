import { dfmAnalysis, dfmInput } from '../../test/support/dfm.fixture';
import {
  featureProfile,
  featureStatus,
} from '../../test/support/dfm-measurement-status.fixture';
import { samplePricingPolicy } from '../../test/support/pricing-policy.sample';
import { ANALYZER_VERSION, SETTINGS_HASH } from '../files/analysis-request';
import { evaluateDfm } from './evaluate-dfm';
import {
  verifiedFeatureProfileSchema,
  type DfmEvaluationOptions,
} from './measurement-status.schema';
import * as approved from './verified-feature-profiles';

describe('미세 피처 부재 승인 목록 (DFM-09)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('항목은 BE 현재 통합 버전·설정 해시로 고정한 검토 완료 기록이다', () => {
    const profiles = approved.VERIFIED_FEATURE_PROFILES;
    for (const profile of profiles) {
      expect(verifiedFeatureProfileSchema.parse(profile)).toEqual(profile);
      expect(`${profile.profileId} ${profile.method}`).not.toMatch(
        /provisional/i,
      );
      // AI 내부 버전·해시를 넣었거나 통합 버전·설정을 바꿨으면 다시 승인한다
      expect([profile.analyzerVersion, profile.settingsHash]).toEqual([
        ANALYZER_VERSION,
        SETTINGS_HASH,
      ]);
    }
    const keys = profiles.map((p) =>
      [p.profileId, p.method, p.analyzerVersion, p.settingsHash].join('|'),
    );
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('호출자가 목록을 주지 않으면 승인 목록으로 부재를 판정한다', () => {
    const input = dfmInput({
      ...dfmAnalysis(),
      minFeatureMm: null,
      measurementStatus: featureStatus('NONE_DETECTED'),
    });
    const judge = (options?: DfmEvaluationOptions) => {
      const result = evaluateDfm(samplePricingPolicy, input, options);
      return {
        verdict: result.checks.find((c) => c.ruleCode === 'MIN_FEATURE')
          ?.verdict,
        issues: result.measurementIssues.map((i) => i.code),
      };
    };
    const unapproved = {
      verdict: undefined,
      issues: ['UNAPPROVED_ABSENCE_PROFILE'],
    };

    expect(judge()).toEqual(unapproved); // 지금 목록은 비어 있다
    jest.replaceProperty(approved, 'VERIFIED_FEATURE_PROFILES', [
      featureProfile,
    ]);
    expect(judge()).toEqual({ verdict: 'PASS', issues: [] });
    // 호출자가 준 목록이 우선한다 (시험·특수 경로)
    expect(judge({ verifiedFeatureProfiles: [] })).toEqual(unapproved);
    jest.replaceProperty(approved, 'VERIFIED_FEATURE_PROFILES', [
      { ...featureProfile, analyzerVersion: 'feature-0.2.2' },
    ]);
    expect(judge()).toEqual(unapproved);
  });
});
