import type { ModelVersion } from './model-versions';

/** 결과 파일 이름 줄기 상한 (BE `RESULT_STEM_MAX`, UTF-16 길이) */
const STEM_MAX = 100;
const RESERVED = String.raw`\/:*?"<>|`;
/** 고친 모양에 붙이는 꼬리 (BE `EDITED`와 같음) */
const EDITED = '_수정';

/** 서버가 거절하는 글자: 경로 구분 · Windows 예약 문자 · 제어문자 (BE `hasForbiddenFileNameChar`와 같은 규칙) */
function forbidden(c: string) {
  const code = c.codePointAt(0) ?? 0;
  return code < 0x20 || code === 0x7f || RESERVED.includes(c);
}

/**
 * '이 모양으로 진행'에서 등록할 결과 파일 이름 (QA A-10). 서버 기본 이름은 계획의 영어 대상 이름("cat figurine")이라
 * 화면이 해석의 한국어 대상 이름(subjectKo)을 넘긴다. 모델 칩 이름(genChipName)과 같게 처음 모양의 이름을 먼저 쓴다.
 * 수정 N을 고르면 서버가 원본을 고친 결과에 붙이는 것처럼 "_수정"을 붙여 한 견적에서 처음 모양과 구분한다(리뷰 !336).
 * 서버가 거절할 글자는 _로 바꾸고 "_수정"까지 100자 안에 들게 자른다(AI가 낸 이름이라 400으로 막히지 않게).
 * 이름을 모르거나 생성이 아닌 흐름(올린 파일 고치기: 서버가 "{원본 이름}_수정")이면 undefined로 서버에 맡긴다
 */
export function resultFileName(
  versions: readonly ModelVersion[],
  jobId: string,
): string | undefined {
  const first = versions[0];
  if (first?.job.kind !== 'GENERATE') return undefined;
  const target = versions.find((v) => v.job.jobId === jobId);
  const subject =
    first.interpretation?.subjectKo ?? target?.interpretation?.subjectKo;
  if (!subject) return undefined;
  const edited = target !== undefined && target !== first;
  const stem = cleanStem(subject, edited ? STEM_MAX - EDITED.length : STEM_MAX);
  if (!stem) return undefined;
  return edited ? `${stem}${EDITED}` : stem;
}

/**
 * 고객이 확정 전 말로 만드는 칩에 직접 붙인 이름 (4차 QA 8번). 고른 모양과 상관없이 그 이름 그대로 등록한다.
 * 서버가 거절할 글자는 _로 바꾸고 100자 안에 들게 자른다. 비면 undefined
 */
export function namedResultFileName(name: string): string | undefined {
  return cleanStem(name, STEM_MAX) || undefined;
}

/** 끝의 .stl을 떼고, 서버가 거절할 글자는 _로 바꾸고, max 글자(UTF-16) 안에 들게 자른다 */
function cleanStem(text: string, max: number): string {
  // 서버는 끝의 .stl을 떼고 줄기를 본다
  const cleaned = [
    ...text
      .trim()
      .replace(/\.stl$/i, '')
      .trim(),
  ]
    .map((c) => (forbidden(c) ? '_' : c))
    .join('');
  let stem = '';
  // 글자(코드 포인트) 단위로 자른다: 이모지 같은 두 칸 글자를 반으로 자르지 않게
  for (const c of cleaned) {
    if (stem.length + c.length > max) break;
    stem += c;
  }
  return stem.trim();
}
