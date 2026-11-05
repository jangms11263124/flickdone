import { reorderOptions, type OrderedOptions } from './reorder-options';

describe('다시 견적 작업 옵션 (reorderOptions)', () => {
  const materials = [
    {
      code: 'STD_GREY',
      name: '표준 회색',
      layerHeightsMm: [0.05, 0.1],
      allowedFinishCodes: ['SANDING', 'POLISH'],
    },
  ];
  const ordered: OrderedOptions = {
    materialCode: 'STD_GREY',
    quantity: 25,
    finishCodes: ['SANDING', 'SUPPORT_REMOVAL'],
    layerHeightMm: 0.1,
  };

  it('지금도 고를 수 있으면 그대로, 필수·비활성·허용 안 된 후공정은 뺀다', () => {
    expect(reorderOptions(ordered, materials)).toEqual({
      materialCode: 'STD_GREY',
      quantity: 25,
      finishCodes: ['SANDING'],
      layerHeightMm: 0.1,
    });
  });

  it('기본 장비가 지원하지 않는 두께는 기본값(null)으로', () => {
    expect(
      reorderOptions({ ...ordered, layerHeightMm: 0.2 }, materials)
        .layerHeightMm,
    ).toBeNull();
  });

  it('못 쓰는 재질이면 재질·후공정·두께를 비우고 수량만 남긴다', () => {
    expect(
      reorderOptions({ ...ordered, materialCode: 'OLD_RESIN' }, materials),
    ).toEqual({
      materialCode: null,
      quantity: 25,
      finishCodes: [],
      layerHeightMm: null,
    });
  });
});
