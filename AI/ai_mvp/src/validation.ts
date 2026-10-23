import { Ajv2020 } from 'ajv/dist/2020.js';
import { aliases, policy, rawSchema } from './assets.js';
import {
  AppError,
  type Extraction,
  type RawItem,
  type Options,
  type SpecPage,
  type ModelContext,
} from './contracts.js';

const ajv = new Ajv2020({
  allErrors: true,
  strict: false,
  allowUnionTypes: true,
});
const validateExtraction = ajv.compile(rawSchema);
export const specSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['pages'],
  properties: {
    pages: {
      type: 'array',
      minItems: 1,
      maxItems: 8,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['page', 'text', 'dimensionsMm', 'dimensionsQuote'],
        properties: {
          page: { type: 'integer', minimum: 1 },
          text: {
            type: 'string',
            maxLength: 16000,
            description:
              '제목만이 아니라 페이지에서 읽을 수 있는 모든 줄의 원문. 파일명, 재질, 수량, 후공정, 치수, 날짜를 빠뜨리지 않는다.',
          },
          dimensionsQuote: { type: ['string', 'null'] },
          dimensionsMm: {
            type: ['object', 'null'],
            additionalProperties: false,
            required: ['x', 'y', 'z'],
            properties: {
              x: { type: 'number', exclusiveMinimum: 0 },
              y: { type: 'number', exclusiveMinimum: 0 },
              z: { type: 'number', exclusiveMinimum: 0 },
            },
          },
        },
      },
    },
  },
};
const validateSpec = ajv.compile(specSchema);
export function parseExtraction(
  raw: string,
  context?: ModelContext,
): Extraction {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new AppError(422, 'SCHEMA_INVALID', 'JSON 객체를 읽을 수 없습니다.');
  }
  if (!validateExtraction(value))
    throw new AppError(
      422,
      'SCHEMA_INVALID',
      ajv.errorsText(validateExtraction.errors, { separator: '; ' }),
    );
  const result = value as Extraction;
  for (const item of result.items) {
    const localIssues = result.issues.filter(
      (issue) =>
        issue.line_ref === item.line_ref ||
        (!issue.line_ref && issue.file_ref === item.file_ref),
    );
    validateFinishes(item, localIssues);
    validateRequiredValues(item, result);
    validateMaterialEvidence(item, context);
    validateExplicitFields(item, localIssues);
    validateDue(item, localIssues, context);
  }
  validateQuestionReferences(result);
  return result;
}
export function parseSpec(raw: string, pageNumbers: number[]): SpecPage[] {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new AppError(422, 'SCHEMA_INVALID', '문서 응답이 JSON이 아닙니다.');
  }
  if (!validateSpec(value))
    throw new AppError(
      422,
      'SCHEMA_INVALID',
      '문서 응답 구조가 맞지 않습니다.',
    );
  const pages = (value as { pages: SpecPage[] }).pages;
  if (
    pages.length !== pageNumbers.length ||
    new Set(pages.map((p) => p.page)).size !== pages.length ||
    pages.some((p) => !pageNumbers.includes(p.page))
  ) {
    throw new AppError(
      422,
      'SPEC_PAGE_MISMATCH',
      '보낸 페이지와 문서 응답의 페이지가 다릅니다.',
    );
  }
  for (const page of pages) {
    if (
      page.dimensionsMm &&
      (!page.dimensionsQuote ||
        !page.text
          .replace(/\s/g, '')
          .includes(page.dimensionsQuote.replace(/\s/g, '')))
    ) {
      throw new AppError(
        422,
        'SPEC_EVIDENCE_MISSING',
        '문서 치수의 원문 근거가 없습니다.',
      );
    }
  }
  return pages.sort((a, b) => a.page - b.page);
}
export const materials = policy.materials;
export const getMaterial = (code: string) =>
  materials.find((m) => m.code === code && m.active !== false);
export function optionErrors(options: Options, allowMissing = true): string[] {
  const errors: string[] = [];
  if (!allowMissing && options.materialCode === null)
    errors.push('재질을 선택해주세요.');
  if (!allowMissing && options.quantity === null)
    errors.push('수량을 입력해주세요.');
  validateQuantity(options, errors);
  const material = options.materialCode
    ? getMaterial(options.materialCode)
    : null;
  if (options.materialCode && !material)
    errors.push('지원하지 않는 재질입니다.');
  validateFinishOptions(options, material, errors);
  validateLayerOption(options, material, errors);
  return errors;
}
export function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function validateFinishes(
  item: RawItem,
  localIssues: Extraction['issues'],
): void {
  if (
    localIssues.some(
      (issue) => issue.field === 'finishes' && issue.type === 'conflict',
    ) &&
    (item.finishes.mode !== 'needs_confirmation' || item.finishes.codes.length)
  )
    throw new AppError(
      422,
      'SCHEMA_INVALID',
      '후공정에 conflict가 있으면 finishes.mode=needs_confirmation,codes=[]여야 합니다. 정정 없는 도색 요청과 후공정 없음 중 하나를 임의로 확정하지 마세요.',
    );
  if (
    ['unspecified', 'explicit_none', 'needs_confirmation'].includes(
      item.finishes.mode,
    ) &&
    item.finishes.codes.length
  )
    throw new AppError(
      422,
      'SCHEMA_INVALID',
      '후공정 미언급/없음/충돌 상태의 codes는 빈 배열이어야 합니다. 요청한 후공정은 specified로 기록하세요.',
    );
}
function validateRequiredValues(item: RawItem, result: Extraction): void {
  if (
    item.quantity !== null &&
    result.issues.some(
      (issue) =>
        issue.line_ref === item.line_ref &&
        issue.field === 'quantity' &&
        ['invalid', 'ambiguous', 'missing', 'conflict'].includes(issue.type),
    )
  )
    throw new AppError(
      422,
      'SCHEMA_INVALID',
      '수량이 invalid/ambiguous/missing/conflict이면 quantity=null이어야 합니다. 0개를 1개로 바꾸지 마세요.',
    );
  if (
    item.material !== null &&
    result.issues.some(
      (issue) =>
        issue.line_ref === item.line_ref &&
        issue.field === 'material' &&
        ['ambiguous', 'missing', 'conflict'].includes(issue.type),
    )
  )
    throw new AppError(
      422,
      'SCHEMA_INVALID',
      '재질이 missing/ambiguous/conflict이면 material=null이어야 합니다. 후공정에서 재질을 추측하지 마세요.',
    );
}
function validateMaterialEvidence(item: RawItem, context?: ModelContext): void {
  if (context && item.material !== null && !item.raw_fields.material?.trim()) {
    const current = context.draft.items.find(
      (i) => `ITEM-${i.itemNo}` === item.line_ref && i.fileId === item.file_ref,
    );
    if (current?.materialCode !== item.material)
      throw new AppError(
        422,
        'SCHEMA_INVALID',
        '새 재질 선택에는 raw_fields.material 원문이 필요합니다. 재질을 말하지 않고 후공정만 요청했다면 material=null로 두고 재질을 질문하세요.',
      );
  }
}
function validateExplicitFields(
  item: RawItem,
  localIssues: Extraction['issues'],
): void {
  const compact = (text: string) => text.toLocaleLowerCase().replace(/\s/g, '');
  const materialQuote = compact(item.raw_fields.material ?? '');
  const explicitMaterial = Object.entries(aliases.materials).find(
    ([code, names]) =>
      [code, ...(names as string[])].some(
        (name) => compact(name) === materialQuote,
      ),
  );
  if (
    item.material === null &&
    explicitMaterial &&
    !localIssues.some((issue) => issue.field === 'material')
  )
    throw new AppError(
      422,
      'SCHEMA_INVALID',
      '원문에 명확히 선택한 재질이 있습니다. 다른 필드의 오류나 파일 미연결 때문에 material을 비우지 말고 해당 재질을 보존하세요.',
    );
  if (
    item.finishes.mode === 'specified' &&
    !item.finishes.codes.length &&
    Object.values(aliases.finishes)
      .flat()
      .some(
        (name) =>
          typeof name === 'string' &&
          compact(item.raw_fields.finishes ?? '').includes(compact(name)),
      )
  )
    throw new AppError(
      422,
      'SCHEMA_INVALID',
      '요청한 표준 후공정 코드를 보존하세요. 미지원 조합도 codes에 요청 코드를 남기고 unsupported 문제와 질문으로 구분해야 합니다.',
    );
}
function validateDue(
  item: RawItem,
  localIssues: Extraction['issues'],
  context?: ModelContext,
): void {
  if (
    (item.due.mode === 'DATE' &&
      localIssues.some(
        (issue) =>
          issue.field === 'due' &&
          ['invalid', 'ambiguous', 'conflict'].includes(issue.type),
      )) ||
    (item.due.mode !== 'DATE' && item.due.date !== null)
  )
    throw new AppError(
      422,
      'SCHEMA_INVALID',
      '미정·과거·모호·충돌 납기는 mode=NEEDS_CONFIRMATION,date=null이어야 합니다. 질문과 확정 날짜를 동시에 출력하지 마세요.',
    );
  if (context && item.due.mode === 'DATE') {
    const reference = new Intl.DateTimeFormat('en-CA', {
      timeZone: context.draft.timeZone,
    }).format(new Date(context.draft.referenceDateTime));
    if (
      !item.due.date ||
      !validDate(item.due.date) ||
      item.due.date < reference
    )
      throw new AppError(
        422,
        'SCHEMA_INVALID',
        '유효하지 않거나 기준일보다 지난 날짜입니다. due.mode=NEEDS_CONFIRMATION,date=null과 납기 질문을 남기세요.',
      );
  }
}
function validateQuestionReferences(result: Extraction): void {
  for (const question of result.clarification_questions) {
    if (
      question.line_refs.some(
        (ref) => !result.items.some((item) => item.line_ref === ref),
      )
    )
      throw new AppError(
        422,
        'SCHEMA_INVALID',
        '질문 line_refs에는 응답 items에 존재하는 라인만 기록하세요.',
      );
    if (question.line_refs.length) {
      const targetFiles = new Set(
        result.items
          .filter((item) => question.line_refs.includes(item.line_ref))
          .map((item) => item.file_ref),
      );
      if (question.file_refs.some((ref) => !targetFiles.has(ref)))
        throw new AppError(
          422,
          'SCHEMA_INVALID',
          '질문 file_refs와 대상 품목의 file_ref가 맞지 않습니다. 이미 첨부된 파일별 기존 ITEM 라인을 유지하고 각 라인에 같은 file_ref를 연결하세요. 공통 재질은 보존하고 수량만 모호하면 null과 quantity ambiguous로 질문하세요.',
        );
    }
  }
}
function validateQuantity(options: Options, errors: string[]): void {
  if (
    options.quantity !== null &&
    (!Number.isSafeInteger(options.quantity) ||
      options.quantity < 1 ||
      options.quantity > 10000)
  )
    errors.push('수량은 1~10,000의 정수여야 합니다.');
}
function validateFinishOptions(
  options: Options,
  material: ReturnType<typeof getMaterial> | null,
  errors: string[],
): void {
  if (new Set(options.finishCodes).size !== options.finishCodes.length)
    errors.push('후공정이 중복됐습니다.');
  for (const code of options.finishCodes) {
    if (!['SANDING', 'PAINTING', 'CLEAR_COAT'].includes(code))
      errors.push('선택 후공정 코드가 올바르지 않습니다.');
    else if (material && !material.finishes_allowed.includes(code))
      errors.push(`${options.materialCode}에서 ${code}을 선택할 수 없습니다.`);
  }
}
function validateLayerOption(
  options: Options,
  material: ReturnType<typeof getMaterial> | null,
  errors: string[],
): void {
  if (
    options.layerHeightMm !== null &&
    (!Number.isFinite(options.layerHeightMm) ||
      options.layerHeightMm <= 0 ||
      (material &&
        !Object.keys(material.sec_per_layer).some(
          (v) => Number(v) === options.layerHeightMm,
        )))
  ) {
    errors.push('해당 재질이 지원하는 레이어 두께를 선택해주세요.');
  }
}
