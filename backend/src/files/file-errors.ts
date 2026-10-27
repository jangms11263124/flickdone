import { HttpStatus } from '@nestjs/common';
import { ApiError } from '../common/api-error';

/** 파일 API 공통 오류 (docs/api.md 11장). 남의 파일도 존재를 드러내지 않고 404 */
export const fileNotFound = () =>
  new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', '찾을 수 없습니다');

/** 원본 삭제가 결정된 파일 (정리·거절·탈퇴 등, ERD 1.9의 첫 번째 판정) */
export const fileDeleted = () =>
  new ApiError(HttpStatus.GONE, 'FILE_DELETED', '삭제된 파일입니다');

/** 업로드 완료(complete) 전 파일 */
export const fileNotReady = () =>
  new ApiError(
    HttpStatus.CONFLICT,
    'FILE_NOT_READY',
    '업로드가 끝나지 않은 파일입니다',
  );
