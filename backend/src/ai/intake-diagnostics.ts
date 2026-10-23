import {
  validOptions,
  type Choice,
  type Extraction,
  type IntakeInput,
  type Options,
  type Proposal,
} from './intake.types';
import { fieldsOf, toProposal as convertProposal } from './intake-adapter';

/** 106: 105의 안전한 변환 결과에 누락 질문·정책상 유효 대안을 더한다. */
export function toProposal(raw: Extraction, input: IntakeInput): Proposal {
  const output = convertProposal(raw, input).proposal;
  if (raw.intent === 'NON_ORDER') {
    output.questions.push('제작할 품목의 요청 내용을 입력해 주세요.');
    return output;
  }
  const dates = new Set(
    raw.items.flatMap((line) =>
      line.due.mode === 'DATE' && line.due.date ? [line.due.date] : [],
    ),
  );
  for (const line of raw.items) addLineConflict(line, input, output);
  if (dates.size > 1)
    output.conflicts.push({
      field: 'requestedDueDate',
      message: '품목별 희망 납기가 다릅니다. 공통 납기를 선택해 주세요.',
      options: [...dates],
      choices: [],
    });
  // 모델의 모호·미지원 문제는 유지하되, 현재값으로 이미 해결된 단순 누락은 제거한다.
  for (const issue of raw.issues) addIssueConflict(issue, input, output);
  output.questions = buildQuestions(raw, output);
  return output;
}

function addLineConflict(
  line: Extraction['items'][number],
  input: IntakeInput,
  output: Proposal,
): void {
  const current = input.items.find(
    (item) => 'ITEM-' + item.itemNo === line.line_ref,
  );
  if (!current) return;
  const fields = fieldsOf(line);
  const merged: Options = { ...current.current, ...fields };
  if (!validOptions(merged, input)) {
    const choices: Choice[] = [];
    const requested = requestedMaterialChoice(merged, fields, input);
    if (requested) choices.push(requested);
    for (const material of input.materials) {
      const option = { ...merged, materialCode: material.code };
      if (validOptions(option, input))
        choices.push({
          label: `${material.name} 재질로 요청 후공정 유지`,
          fields: {
            ...fields,
            materialCode: material.code,
            finishCodes: option.finishCodes,
          },
        });
    }
    if (validOptions(current.current, input) && current.current.materialCode)
      choices.push({
        label: '기존 재질·후공정·적층 높이 유지',
        fields: {
          materialCode: current.current.materialCode,
          finishCodes: current.current.finishCodes,
          layerHeightMm: current.current.layerHeightMm,
        },
      });
    const unique = [
      ...new Map(
        choices.map((choice) => [JSON.stringify(choice.fields), choice]),
      ).values(),
    ];
    output.conflicts.push({
      itemNo: current.itemNo,
      field: 'options',
      message: '변경 후 재질·후공정·적층 높이 조합을 확인해 주세요.',
      options: unique.map((choice) => choice.label),
      choices: unique,
    });
  }
}
function addIssueConflict(
  issue: Extraction['issues'][number],
  input: IntakeInput,
  output: Proposal,
): void {
  const item = input.items.find(
    (item) => `ITEM-${item.itemNo}` === issue.line_ref,
  );
  if (issue.type === 'missing' && item) {
    if (
      issue.field === 'material' &&
      !output.missing.some(
        (missing) =>
          missing.itemNo === item.itemNo && missing.field === 'materialCode',
      )
    )
      return;
    if (
      issue.field === 'quantity' &&
      !output.missing.some(
        (missing) =>
          missing.itemNo === item.itemNo && missing.field === 'quantity',
      )
    )
      return;
  }
  if (
    issue.type === 'unsupported' &&
    item &&
    ['finishes', 'layer_height_mm'].includes(issue.field) &&
    output.conflicts.some(
      (conflict) =>
        conflict.itemNo === item.itemNo && conflict.field === 'options',
    )
  )
    return;
  if (
    issue.type !== 'missing' ||
    !['material', 'quantity'].includes(issue.field)
  )
    output.conflicts.push({
      ...(item ? { itemNo: item.itemNo } : {}),
      field: issue.field,
      message: `요청하신 ${{ material: '재질', quantity: '수량', finishes: '후공정', due: '희망 납기', item: '파일 연결', layer_height_mm: '적층 높이' }[issue.field]} 조건을 다시 확인해 주세요.`,
      options: [],
      choices: [],
    });
}
function buildQuestions(raw: Extraction, output: Proposal): string[] {
  return [
    ...new Set([
      ...output.missing.map(
        (missing) =>
          `${missing.itemNo}번 품목의 ${missing.field === 'materialCode' ? '재질' : '수량'}을 알려 주세요.`,
      ),
      ...output.conflicts.map((conflict) => conflict.message),
      ...(output.unboundCandidates.length
        ? ['임시 후보의 파일과 품목을 직접 선택해 연결해 주세요.']
        : []),
      ...raw.clarification_questions
        .filter((question) =>
          question.fields.some((field) =>
            fieldNeedsQuestion(field, question, raw, output),
          ),
        )
        .map((question) => question.question),
    ]),
  ];
}

function fieldNeedsQuestion(
  field: Extraction['clarification_questions'][number]['fields'][number],
  question: Extraction['clarification_questions'][number],
  raw: Extraction,
  output: Proposal,
): boolean {
  if (field === 'item')
    return (
      output.unboundCandidates.length > 0 ||
      raw.issues.some((issue) => issue.field === 'item')
    );
  if (field === 'material' || field === 'quantity')
    return (
      output.missing.some(
        (missing) =>
          (question.line_refs.length === 0 ||
            question.line_refs.includes(`ITEM-${missing.itemNo}`)) &&
          missing.field ===
            (field === 'material' ? 'materialCode' : 'quantity'),
      ) ||
      raw.issues.some(
        (issue) => issue.field === field && issue.type !== 'missing',
      )
    );
  return raw.issues.some((issue) => issue.field === field);
}

function requestedMaterialChoice(
  merged: Options,
  fields: ReturnType<typeof fieldsOf>,
  input: IntakeInput,
): Choice | undefined {
  const proposedMaterial = input.materials.find(
    (m) => m.code === merged.materialCode,
  );
  if (!proposedMaterial) return undefined;
  const compatible: Options = {
    ...merged,
    finishCodes: merged.finishCodes.filter((code) =>
      proposedMaterial.allowedFinishCodes.includes(code),
    ),
    layerHeightMm:
      merged.layerHeightMm !== null &&
      proposedMaterial.layerHeightsMm.includes(merged.layerHeightMm)
        ? merged.layerHeightMm
        : null,
  };
  if (validOptions(compatible, input))
    return {
      label: `${proposedMaterial.name} 재질과 호환 후공정 사용`,
      fields: {
        materialCode: proposedMaterial.code,
        finishCodes: compatible.finishCodes,
        layerHeightMm: compatible.layerHeightMm,
        ...(fields.quantity ? { quantity: fields.quantity } : {}),
      },
    };

  return undefined;
}
