import {
  ANALYSIS_SETTINGS,
  analysisRequested,
  SETTINGS_HASH,
} from './analysis-request';

describe('analysisRequested', () => {
  it('분석기 버전은 작업에 기록된 값을 쓴다 (감시기 재발행 때 상수가 바뀌어도 처음 요청과 같다)', () => {
    expect(
      analysisRequested(
        { id: 'job-1', analyzerVersion: '0.0.9' },
        { id: 'file-1', storageKey: 'files/a.stl', unit: 'INCH' },
      ),
    ).toEqual({
      jobId: 'job-1',
      fileId: 'file-1',
      storageKey: 'files/a.stl',
      unit: 'INCH',
      analyzerVersion: '0.0.9',
      settings: ANALYSIS_SETTINGS,
      settingsHash: SETTINGS_HASH,
    });
  });
});
