import type { Extraction, IntakeInput } from '../../src/ai/intake.types';

export function intakeInput(): IntakeInput {
  return {
    text: '투명 레진 2개',
    today: '2026-10-21',
    history: [],
    items: [
      {
        itemNo: 1,
        fileName: 'case.stl',
        fileRef: 'fil_case',
        current: {
          materialCode: null,
          quantity: null,
          finishCodes: [],
          layerHeightMm: null,
        },
      },
    ],
    materials: [
      {
        code: 'STD_GREY',
        name: '회색',
        layerHeightsMm: [0.05, 0.1],
        allowedFinishCodes: ['SANDING', 'PAINTING'],
      },
      {
        code: 'CLEAR',
        name: '투명',
        layerHeightsMm: [0.05, 0.1],
        allowedFinishCodes: ['SANDING', 'CLEAR_COAT'],
      },
    ],
    finishes: [
      { code: 'SANDING', name: '샌딩' },
      { code: 'PAINTING', name: '도색' },
      { code: 'CLEAR_COAT', name: '투명 코팅' },
    ],
    keywords: { caution: ['의료', '식품 접촉', '인증'], prohibited: ['무기'] },
  };
}
export function intakeExtraction(
  patch: Partial<Extraction['items'][number]> = {},
): Extraction {
  return {
    intent: 'ORDER_REQUEST',
    items: [
      {
        line_ref: 'ITEM-1',
        file_ref: 'fil_case',
        material: 'CLEAR',
        quantity: 2,
        layer_height_mm: null,
        finishes: { mode: 'unspecified', codes: [] },
        due: { mode: 'UNSPECIFIED', date: null },
        raw_fields: {
          material: '투명 레진',
          quantity: '2개',
          finishes: null,
          due: null,
        },
        ...patch,
      },
    ],
    issues: [],
    clarification_questions: [],
  };
}
