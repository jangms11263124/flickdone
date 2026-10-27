/** API 5장: 재질 미확정과 실제 분석 미완료를 독립적으로 검토한다. */
export const unresolvedMaterialCases = [
  {
    unknown: true,
    complete: true,
    reasons: [{ code: 'UNKNOWN_MATERIAL_OR_FINISH', itemNo: 1 }],
  },
  { unknown: false, complete: true, reasons: [{ code: 'AI_UNRESOLVED' }] },
  {
    unknown: true,
    complete: false,
    reasons: [
      { code: 'UNKNOWN_MATERIAL_OR_FINISH', itemNo: 1 },
      { code: 'ANALYSIS_FAILED', itemNo: 1 },
    ],
  },
  {
    unknown: false,
    complete: false,
    reasons: [
      { code: 'ANALYSIS_FAILED', itemNo: 1 },
      { code: 'AI_UNRESOLVED' },
    ],
  },
] as const;
