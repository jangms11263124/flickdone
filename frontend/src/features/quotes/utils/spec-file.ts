import { isApiError } from '@/lib/api';
import { MAX_MODEL_BYTES } from '@/features/files/utils/model-file';
import { uploadErrorMessage } from '@/features/files/utils/upload-error-message';
import type { DraftQuote, InterpretResult } from '../api/quotes-api';

/** 사양서로 붙일 수 있는 형식 (docs/api.md 3장 upload-url `SPEC_DOC`. .jpeg도 JPG) */
export const SPEC_EXTENSIONS = ['pdf', 'png', 'jpg', 'jpeg'] as const;

/** 파일 고르기 창에서 사양서 형식만 보이게 한다 */
export const SPEC_ACCEPT = SPEC_EXTENSIONS.map((ext) => `.${ext}`).join(',');

/** 사양서를 붙인 뒤 AI 대화 예시 칩 맨 앞에 두는 글 (docs/screens.md 5장 64번) */
export const SPEC_EXAMPLE = '사양서대로 채워줘';

const FORMAT_MESSAGE = 'PDF · PNG · JPG 파일만 붙일 수 있어요.';
const SIZE_MESSAGE = '사양서는 100MB까지 붙일 수 있어요.';

/** 올리기 전에 고른 파일을 확인한다. 붙일 수 없으면 고객 문구, 붙일 수 있으면 null */
export function checkSpecFile(file: { name: string; size: number }) {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (
    !file.name.includes('.') ||
    !(SPEC_EXTENSIONS as readonly string[]).includes(ext)
  ) {
    return FORMAT_MESSAGE;
  }
  if (file.size > MAX_MODEL_BYTES) return SIZE_MESSAGE;
  if (file.size === 0) return '빈 파일은 붙일 수 없어요.';
  return null;
}

/**
 * 사양서 올리기 · 붙이기 실패를 고객 문구로 (docs/api.md 3장 upload-url · complete, 5장 PATCH /quotes `specFileId`).
 * 형식 · 크기는 3D 모델 문구 대신 사양서 문구로, 다른 견적에 이미 쓴 사양서(400 VALIDATION_FAILED)는 다시 고르게 한다
 */
export function specErrorMessage(
  error: unknown,
  stage: 'upload' | 'attach' = 'attach',
) {
  if (isApiError(error, 'UNSUPPORTED_FILE_FORMAT')) return FORMAT_MESSAGE;
  if (isApiError(error, 'FILE_TOO_LARGE')) return SIZE_MESSAGE;
  if (isApiError(error, 'VALIDATION_FAILED')) {
    // 올리기 단계의 400은 파일 이름이 맞지 않을 때다. 견적에 붙일 때의 400만 다른 견적에 쓴 사양서다
    return stage === 'attach'
      ? '다른 견적에 붙인 사양서예요. 파일을 다시 골라주세요.'
      : '파일 이름을 확인하고 다시 골라주세요.';
  }
  if (isApiError(error, 'FILE_DELETED')) {
    return '올린 시간이 지났어요. 파일을 다시 골라주세요.';
  }
  if (isApiError(error, 'FILE_NOT_READY')) {
    return '사양서를 다 올리지 못했어요. 다시 골라주세요.';
  }
  return uploadErrorMessage(error);
}

/**
 * 견적에 붙은 사양서 (docs/api.md 5장 접수용 형식 specFile).
 * interpreted: 2차 QA 39(11/14)부터 늘 true. 사양서는 읽었든 못 읽었든 운영자 확인 사유가 아니다
 * parsed: 마지막 전용 파싱의 상태 · 읽은 칸 · 지금 품목에 다 맞춰 넣었는지(complete) (2차 QA 39)
 */
export type AttachedSpec = NonNullable<DraftQuote['specFile']>;

const PARSED_FIELD_LABEL: Record<
  NonNullable<AttachedSpec['parsed']>['fields'][number],
  string
> = {
  materialCode: '재질',
  layerHeightMm: '고정밀 출력',
  quantity: '수량',
  finishCodes: '후처리',
  requestedDueDate: '희망 수령일',
};

/**
 * 사양서를 붙인 결과를 알림 영역(화면에는 숨김, docs/ui-rules.md 5.7 · 10.4)에 읽을 말.
 * 읽은 칸은 제작 조건에 이미 들어가 화면이 바뀌므로 보이는 줄은 더하지 않는다. 파싱 전이면 빈 글
 */
export function specParsedMessage(spec: AttachedSpec | null) {
  const parsed = spec?.parsed;
  if (!parsed) return '';
  if (parsed.status === 'PARSED') {
    const fields = parsed.fields
      .map((field) => PARSED_FIELD_LABEL[field])
      .join(' · ');
    // 다 맞춰 넣지 못했으면(못 맞춘 칸 · 어느 품목인지 모르는 행) 나머지는 고객이 고른다.
    // 사양서는 운영자 확인 사유가 아니다(2차 QA 39, 11/14 결정)
    return parsed.complete
      ? `사양서에서 읽어 제작 조건에 넣었어요: ${fields}`
      : `사양서에서 읽어 제작 조건에 넣었어요: ${fields}. 나머지는 제작 조건에서 골라주세요.`;
  }
  return '사양서를 읽지 못했어요. 제작 조건을 직접 골라주세요.';
}

/** 사양서에서 찾은 근거: 쪽 번호와 사양서 글 */
export type SpecEvidence = { page: number; quote: string };

/**
 * 해석 결과의 근거 중 사양서에서만 찾은 것(쪽 번호가 있는 것)을 칸 키로 모은다.
 * 칸 키는 제안 · 채운 줄과 같다(품목 칸 `item:번호:칸`, 희망 수령일 `due`).
 * 고객 글에서 찾은 근거(쪽 번호 없음)는 바로 위 글을 되풀이해 넣지 않는다 (docs/screens.md 5장 20번)
 */
export function specEvidence(
  result: InterpretResult | null,
): ReadonlyMap<string, SpecEvidence> {
  const map = new Map<string, SpecEvidence>();
  if (!result) return map;
  for (const row of result.items) {
    for (const [field, evidence] of Object.entries(row.evidence)) {
      if (evidence.page !== undefined && evidence.quote.trim()) {
        map.set(`item:${row.itemNo}:${field}`, {
          page: evidence.page,
          quote: evidence.quote.trim(),
        });
      }
    }
  }
  const due = result.common.evidence.requestedDueDate;
  if (due?.page !== undefined && due.quote.trim()) {
    map.set('due', { page: due.page, quote: due.quote.trim() });
  }
  return map;
}
