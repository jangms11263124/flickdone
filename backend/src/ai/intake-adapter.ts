import {
  emptyProposal,
  validOptions,
  type Extraction,
  type Fields,
  type IntakeInput,
  type Options,
} from './intake.types';

export function fieldsOf(line: Extraction['items'][number]): Fields {
  return {
    ...(line.material ? { materialCode: line.material } : {}),
    ...(line.quantity !== null ? { quantity: line.quantity } : {}),
    ...(['specified', 'explicit_none'].includes(line.finishes.mode)
      ? { finishCodes: line.finishes.codes }
      : {}),
    ...(line.layer_height_mm !== null
      ? { layerHeightMm: line.layer_height_mm }
      : {}),
  };
}

/** 105: 안전한 필드 변환. 해결이 필요한 경우 직접 입력으로 복구하고 잘못된 조합은 보류한다. */
export function toProposal(raw: Extraction, input: IntakeInput) {
  const output = emptyProposal(input);
  let requiresConfirmation =
    raw.intent !== 'ORDER_REQUEST' || raw.issues.length > 0;
  const dates = new Set<string>();
  for (const line of raw.items) {
    const fields = fieldsOf(line);
    const evidence = evidenceOf(line);
    const current = input.items.find(
      (item) => 'ITEM-' + item.itemNo === line.line_ref,
    );
    if (line.due.mode === 'DATE' && line.due.date) {
      dates.add(line.due.date);
      if (line.raw_fields.due)
        output.common.evidence.requestedDueDate = {
          quote: line.raw_fields.due,
        };
    }
    if (!current) {
      output.unboundCandidates.push({
        candidateRef: line.line_ref,
        fileRef: line.file_ref,
        fields,
        evidence,
      });
      requiresConfirmation = true;
      continue;
    }
    const merged: Options = { ...current.current, ...fields };
    if (!validOptions(merged, input)) {
      delete fields.materialCode;
      delete fields.finishCodes;
      delete fields.layerHeightMm;
      requiresConfirmation = true;
    }
    output.items.push({ itemNo: current.itemNo, fields, evidence });
  }
  output.missing = input.items.flatMap((item) => {
    const fields =
      output.items.find((row) => row.itemNo === item.itemNo)?.fields ?? {};
    const merged = { ...item.current, ...fields };
    return [
      ...(!merged.materialCode
        ? [{ itemNo: item.itemNo, field: 'materialCode' as const }]
        : []),
      ...(!merged.quantity
        ? [{ itemNo: item.itemNo, field: 'quantity' as const }]
        : []),
    ];
  });
  if (dates.size === 1) output.common.requestedDueDate = [...dates][0]!;
  if (dates.size > 1 || output.missing.length > 0) requiresConfirmation = true;
  return { proposal: output, requiresConfirmation };
}

export function evidenceOf(line: Extraction['items'][number]) {
  return Object.fromEntries(
    Object.entries(line.raw_fields)
      .filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      )
      .map(([key, quote]) => [
        {
          material: 'materialCode',
          quantity: 'quantity',
          finishes: 'finishCodes',
          due: 'requestedDueDate',
        }[key] ?? key,
        { quote },
      ]),
  );
}
