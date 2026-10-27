import { resolveProductionFile } from './production-file';

describe('resolveProductionFile (ERD 6.4)', () => {
  it('mm 출력용 파일이 있으면 단위와 상관없이 그 파일', () => {
    for (const unit of ['MM', 'INCH'] as const)
      expect(
        resolveProductionFile({
          unit,
          storageKey: 'files/a',
          outputStorageKey: 'analyses/k/1/out.stl',
        }),
      ).toEqual({ source: 'OUTPUT', key: 'analyses/k/1/out.stl' });
  });

  it('출력용 파일이 없으면 MM 원본만, INCH는 출력할 수 없다', () => {
    expect(
      resolveProductionFile({
        unit: 'MM',
        storageKey: 'files/a',
        outputStorageKey: null,
      }),
    ).toEqual({ source: 'ORIGINAL', key: 'files/a' });
    expect(
      resolveProductionFile({
        unit: 'INCH',
        storageKey: 'files/a',
        outputStorageKey: undefined,
      }),
    ).toBeNull();
  });
});
