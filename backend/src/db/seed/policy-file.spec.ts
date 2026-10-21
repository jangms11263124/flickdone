import { samplePolicyFile as sample } from '../../../test/support/policy-file.sample';
import { buildPolicySettings, policyFileSchema } from './policy-file';
import { toSnapshot } from './import-policy';

describe('더미 정책 파일 → 테이블 형식', () => {
  it('장비 셋업은 분→초, 후공정 가격 형식은 대문자 enum으로 바꾼다', () => {
    const snap = toSnapshot(sample);
    expect(snap.machineProfiles[0]?.setupSeconds).toBe(600);
    expect(snap.finishes.map((f) => f.pricingType)).toEqual([
      'PER_ITEM',
      'PER_SURFACE',
    ]);
    expect(snap.finishes[1]?.overhangMultiplier).toBe(2.0);
    expect(snap.finishes[0]?.krwPerCm2).toBe(0);
  });

  it('레이어당 시간 키는 DB 레이어 두께 형식(소수 2자리)으로 바꾼다', () => {
    const snap = toSnapshot(sample);
    expect(snap.materials[0]?.secPerLayer).toEqual({
      '0.05': 3.5,
      '0.10': 4.0,
    });
  });

  it('정책 설정 6개 키를 만들고 설계 기본값(적재 간격·레진 탱크·검토 기준)을 채운다', () => {
    const settings = buildPolicySettings(sample);
    expect(Object.keys(settings).sort((a, b) => a.localeCompare(b))).toEqual([
      'CALENDAR',
      'DFM',
      'ORDER',
      'PRICING',
      'RAG',
      'REVIEW',
    ]);
    expect(settings.PRICING).toMatchObject({
      nesting_gap_mm: 5,
      default_machine_code: 'SLA_F4',
      vat_rate: 0.1,
    });
    expect(settings.REVIEW).toMatchObject({
      quote_total_krw_gte: 3000000,
      resin_tank_mm3: 5_000_000,
    });
    expect(settings.REVIEW).not.toHaveProperty('lead_time_business_days_lt');
    expect(settings.DFM).toMatchObject({ min_wall_fail_mm: 0.4 });
    expect(settings.ORDER).toEqual({ auto_queue_on_paid: false });
  });

  it('형식이 어긋난 파일은 거부한다', () => {
    expect(() => policyFileSchema.parse({ policy_version: 'x' })).toThrow();
  });
});
