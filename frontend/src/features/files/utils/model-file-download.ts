import { isApiError } from '@/lib/api';

const GENERIC = '모델 파일을 받지 못했어요. 잠시 후 다시 받아주세요.';

/**
 * 모델 파일 받기(GET /files/{fileId}/download-url, 원본) 실패를 화면 문구로 바꾼다 (5차 QA 24번).
 * 서버 message 대신 코드별 문구를 쓴다. 남의 파일은 서버가 존재를 드러내지 않고 404로 답한다
 */
export function modelFileDownloadFailure(error: unknown): string {
  if (!isApiError(error)) return GENERIC;
  switch (error.code) {
    case 'FILE_DELETED':
      return '파일이 삭제돼 받을 수 없어요.';
    case 'FILE_NOT_READY':
      return '파일을 아직 올리는 중이에요. 잠시 후 다시 받아주세요.';
    case 'NOT_FOUND':
      return '파일을 찾을 수 없어요.';
    case 'STORAGE_UNAVAILABLE':
      return '파일 저장소에 연결할 수 없어요. 잠시 후 다시 받아주세요.';
    case 'LOGIN_REQUIRED':
    case 'UNAUTHORIZED':
      return '로그인이 끝났어요. 다시 로그인한 뒤 받아주세요.';
    default:
      return GENERIC;
  }
}
