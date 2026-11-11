import { NETWORK_ERROR, isApiError } from '@/lib/api';
import { STORAGE_UPLOAD_FAILED } from '../api/files-api';

/** 요청이 많을 때 공통 문구 (와이어프레임 14 "요청이 너무 많음") */
export const RATE_LIMITED_MESSAGE =
  '요청이 많아 잠시 멈췄어요. 잠시 후 다시 시도해주세요.';

export const GUEST_FILE_LIMIT_MESSAGE =
  '비회원은 파일을 20개까지 올릴 수 있어요. 로그인하면 계속할 수 있어요.';

/** 완료 알리기를 다시 하기 전 안내 (와이어프레임 14 "업로드 마무리 실패") */
export const RETRYING_MESSAGE = '올리는 중 문제가 생겨 3초 뒤 다시 시도해요.';

const MESSAGES: Record<string, string> = {
  UNSUPPORTED_FILE_FORMAT: 'STL · OBJ 파일만 올릴 수 있어요.',
  FILE_TOO_LARGE: '파일당 100MB까지 올릴 수 있어요.',
  RATE_LIMITED: RATE_LIMITED_MESSAGE,
  // 고객이 한 일은 '올리기'라 '저장'이라고 쓰지 않는다 (S15P31D110-344)
  STORAGE_UNAVAILABLE:
    '서버 문제로 올리지 못했어요. 잠시 후 다시 시도해주세요.',
  [STORAGE_UPLOAD_FAILED]: '파일을 보내지 못했어요. 다시 시도해주세요.',
  UPLOAD_NOT_FOUND: '파일이 끝까지 올라가지 않았어요. 다시 시도해주세요.',
  FILE_DELETED: '업로드 시간이 지났어요. 다시 시도해주세요.',
  FORBIDDEN: '고객 계정으로만 파일을 올릴 수 있어요.',
  [NETWORK_ERROR]:
    '서버에 연결할 수 없어요. 연결을 확인하고 다시 시도해주세요.',
};

/** 파일 올리기 실패를 고객 문구로 바꾼다 (docs/api.md 3장 upload-url · complete 에러) */
export function uploadErrorMessage(error: unknown) {
  // 비회원 세션당 파일 20개 (docs/api.md 2장 비회원 세션 남용 방지)
  if (
    isApiError(error, 'RATE_LIMITED') &&
    error.details.reason === 'GUEST_FILE_LIMIT'
  ) {
    return GUEST_FILE_LIMIT_MESSAGE;
  }
  // hasOwn: 'constructor' 같은 코드가 Object.prototype의 함수를 집어 오지 않게
  if (isApiError(error) && Object.hasOwn(MESSAGES, error.code)) {
    return MESSAGES[error.code];
  }
  return '파일을 올리지 못했어요. 다시 시도해주세요.';
}
