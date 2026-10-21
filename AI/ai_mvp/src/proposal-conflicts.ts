import { randomUUID } from 'node:crypto';
import { policy } from './assets.js';
import type { Conflict, Options, Suggestion } from './contracts.js';
import { getMaterial, optionErrors } from './validation.js';

const optionGroup = (value: Options): Partial<Options> => ({
  materialCode: value.materialCode,
  finishCodes: [...value.finishCodes],
  layerHeightMm: value.layerHeightMm,
});
/** Hold the entire coupled change; each alternative is validated as a whole. */
export function holdConflictingOptions(
  suggestion: Suggestion,
  current: Options,
): Conflict | null {
  const combined = { ...current, ...suggestion.fields };
  if (!optionErrors(combined).length) return null;
  const proposedFields = { ...suggestion.fields };
  delete proposedFields.quantity;
  delete suggestion.fields.materialCode;
  delete suggestion.fields.finishCodes;
  delete suggestion.fields.layerHeightMm;
  const conflict: Conflict = {
    conflictId: randomUUID(),
    itemNo: suggestion.itemNo,
    lineRef: suggestion.lineRef,
    fields: [],
    code: 'OPTIONS_INCOMPATIBLE',
    message:
      '재질·후공정·레이어 두께의 조합을 확인하고 적용할 조건을 선택해주세요.',
    proposedFields,
    options: [],
  };
  const material = combined.materialCode
    ? getMaterial(combined.materialCode)
    : null;
  if ('materialCode' in proposedFields) conflict.fields.push('material');
  if (
    combined.finishCodes.some(
      (code) =>
        !['SANDING', 'PAINTING', 'CLEAR_COAT'].includes(code) ||
        (material && !material.finishes_allowed.includes(code)),
    )
  )
    conflict.fields.push('finishes');
  if (
    combined.layerHeightMm !== null &&
    (!Number.isFinite(combined.layerHeightMm) ||
      combined.layerHeightMm <= 0 ||
      (material &&
        !Object.keys(material.sec_per_layer).some(
          (height) => Number(height) === combined.layerHeightMm,
        )))
  )
    conflict.fields.push('layer_height_mm');
  if (!conflict.fields.length) conflict.fields.push('finishes');
  if (material) {
    const heights = Object.keys(material.sec_per_layer).map(Number);
    const supported = policy.finishes.map((finish) => finish.code);
    const adjusted: Options = {
      ...combined,
      finishCodes: [...new Set(combined.finishCodes)].filter(
        (code) =>
          supported.includes(code) &&
          ['SANDING', 'PAINTING', 'CLEAR_COAT'].includes(code) &&
          material.finishes_allowed.includes(code),
      ),
      layerHeightMm:
        combined.layerHeightMm !== null &&
        heights.includes(combined.layerHeightMm)
          ? combined.layerHeightMm
          : heights.includes(0.1)
            ? 0.1
            : heights[0],
    };
    if (!optionErrors(adjusted).length) {
      const finishes =
        adjusted.finishCodes
          .map(
            (code) =>
              policy.finishes.find((finish) => finish.code === code)?.name ??
              code,
          )
          .join(', ') || '선택 후공정 없음';
      conflict.options.push({
        optionId: 'USE_REQUESTED_MATERIAL',
        label: `${material.name} / ${finishes} / ${adjusted.layerHeightMm ?? 0.1}mm로 적용`,
        fields: optionGroup(adjusted),
      });
    }
  }
  if (suggestion.itemNo !== null && !optionErrors(current).length) {
    const materialName = current.materialCode
      ? (getMaterial(current.materialCode)?.name ?? current.materialCode)
      : '재질 미정';
    const finishes =
      current.finishCodes
        .map(
          (code) =>
            policy.finishes.find((finish) => finish.code === code)?.name ??
            code,
        )
        .join(', ') || '선택 후공정 없음';
    conflict.options.push({
      optionId: 'KEEP_CURRENT',
      label: `${materialName} / ${finishes} / ${current.layerHeightMm ?? 0.1}mm 유지`,
      fields: optionGroup(current),
    });
  }
  return conflict;
}
