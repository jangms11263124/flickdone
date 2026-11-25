import { createHash } from 'node:crypto';
import {
  ANALYSIS_SETTINGS,
  analysisRequested,
  DISPLAY_PREVIEW_SETTINGS,
  DISPLAY_PREVIEW_SETTINGS_HASH,
  EXHIBIT_DISPLAY_PREVIEW_SETTINGS,
  EXHIBIT_DISPLAY_PREVIEW_SETTINGS_HASH,
  SETTINGS_HASH,
} from './analysis-request';

const sha256 = (value: object) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

describe('analysisRequested', () => {
  it('분석기 버전은 작업에 기록된 값을 쓴다 (감시기 재발행 때 상수가 바뀌어도 처음 요청과 같다)', () => {
    expect(
      analysisRequested(
        { id: 'job-1', analyzerVersion: '0.0.9' },
        {
          id: 'file-1',
          storageKey: 'files/a.stl',
          unit: 'INCH',
          uploadKey: 'uploads/a.stl',
        },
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

  it.each([
    'model-jobs/mjb_1/a/result.stl',
    'master-mode-result:model-jobs/mjb_1/a/result.stl',
    'master-mode-source:master-mode/0123456789abcdef0123456789abcdef.stl',
  ])(
    '고객이 올리지 않은 파일(%s)은 화면용 미리보기를 요구한다 (S15P31D110-452)',
    (uploadKey) => {
      const request = analysisRequested(
        { id: 'job-1', analyzerVersion: '0.2.8' },
        { id: 'file-1', storageKey: 'files/a.stl', unit: 'MM', uploadKey },
      );
      expect(request.settings).toEqual({
        ...ANALYSIS_SETTINGS,
        displayPreview: true,
      });
      expect(request.settings).toBe(DISPLAY_PREVIEW_SETTINGS);
      expect(request.settingsHash).toBe(DISPLAY_PREVIEW_SETTINGS_HASH);
    },
  );

  it.each([
    'exhibits/0123456789abcdef0123456789abcdef.stl',
    'exhibit-estimate:exhibits/0123456789abcdef0123456789abcdef.obj',
  ])(
    '작품 파일(%s)은 결을 남기려고 10만 면 화면용 미리보기를 요구한다',
    (uploadKey) => {
      const request = analysisRequested(
        { id: 'job-1', analyzerVersion: '0.2.8' },
        { id: 'file-1', storageKey: 'files/a.stl', unit: 'MM', uploadKey },
      );
      expect(request.settings).toEqual({
        ...ANALYSIS_SETTINGS,
        displayPreview: true,
        displayPreviewFaces: 100_000,
      });
      expect(request.settingsHash).toBe(EXHIBIT_DISPLAY_PREVIEW_SETTINGS_HASH);
      expect(EXHIBIT_DISPLAY_PREVIEW_SETTINGS_HASH).toBe(
        sha256(EXHIBIT_DISPLAY_PREVIEW_SETTINGS),
      );
    },
  );

  it('두 설정의 해시는 보낸 설정의 sha256이고 서로 다르다 (미리보기 없는 결과를 재사용하지 않게)', () => {
    expect(SETTINGS_HASH).toBe(sha256(ANALYSIS_SETTINGS));
    expect(DISPLAY_PREVIEW_SETTINGS_HASH).toBe(
      sha256(DISPLAY_PREVIEW_SETTINGS),
    );
    expect(DISPLAY_PREVIEW_SETTINGS_HASH).not.toBe(SETTINGS_HASH);
  });
});
