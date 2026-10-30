import { backfillReport } from './backfill-embeddings';

/** -187 동작표 15·16: 백필 스크립트의 종료 코드 (배포 점검에서 멈추는지) */
const ok = { embedded: 2, failed: 0, left: 0 };

describe('백필 결과 → 종료 코드', () => {
  it('모두 채웠고 빠진 이력이 없으면 0', () => {
    expect(backfillReport(ok, ok, null)).toEqual({
      lines: [
        '출력 이력: 저장 2, 실패 0, 못 한 것 0',
        '열린 견적 메시: 저장 2, 실패 0, 못 한 것 0',
      ],
      exitCode: 0,
    });
  });

  it('활성 버전이 없으면(결과 null) 아무것도 안 했다고 알리고 1 (15)', () => {
    expect(backfillReport(null, null, '경고')).toEqual({
      lines: [
        '활성 임베딩 버전이 없음 (AI 제공자 연결 전). 아무것도 하지 않음',
        '경고',
      ],
      exitCode: 1,
    });
  });

  it.each([
    ['이력 실패', { ...ok, failed: 1 }, ok, null],
    ['메시 실패', ok, { ...ok, failed: 1 }, null],
    ['연속 실패로 못 한 것', { ...ok, left: 3 }, ok, null],
    ['빠진 이력 경고', ok, ok, '활성 버전(v1) 벡터가 있는 출력 이력 1/2건'],
  ])('%s → 1 (16)', (_, history, meshes, warning) => {
    expect(backfillReport(history, meshes, warning).exitCode).toBe(1);
  });
});
