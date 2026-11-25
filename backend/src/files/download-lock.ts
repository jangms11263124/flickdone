import { HttpStatus } from '@nestjs/common';
import { ApiError } from '../common/api-error';
import type { uploadedFiles } from '../db/schema';

/** 고객이 서명 PUT(POST /files/upload-url)으로 직접 올린 파일의 임시 키 앞부분 (newObjectKey('uploads')) */
const CUSTOMER_UPLOAD_PREFIX = 'uploads/';

/**
 * 고객이 원본을 받을 수 있는 파일인지 (S15P31D110-452). 고객이 직접 올린 파일만 받는다.
 * 그 밖의 고객 파일은 서버가 만든 출력용 형상이라 주문·결제와 상관없이 고객에게 원본을 주지 않는다:
 * 말로 만들기 결과(accept, upload_key = 작업 결과 키 · master-mode-result:…), 작품 견적 복사본(exhibits/…),
 * 작품 기부 견적용 복사본(exhibit-estimate:…). upload_key는 서버가 만들 때 정하는 출처라 고객이 바꿀 수 없다.
 * 막을 출처를 하나씩 세지 않고 허용할 출처 하나만 둬서 새 생성 경로가 생겨도 기본으로 막힌다.
 * 운영자·관리자는 부르는 쪽에서 이 판정을 건너뛴다
 */
export function customerMayDownload(
  file: Pick<typeof uploadedFiles.$inferSelect, 'uploadKey'>,
): boolean {
  return file.uploadKey.startsWith(CUSTOMER_UPLOAD_PREFIX);
}

/**
 * 고객이 직접 올리지 않은 파일의 화면용 미리보기 메시(분석 displayPreview)가 아직 없고 분석이 도는 중.
 * 뷰어는 FILE_NOT_READY를 받으면 잠시 뒤 다시 묻는다 (S15P31D110-452)
 */
export const previewPending = () =>
  new ApiError(
    HttpStatus.CONFLICT,
    'FILE_NOT_READY',
    '화면용 미리보기를 만드는 중입니다',
    { reason: 'PREVIEW_PENDING' },
  );

/** 분석이 끝났는데(실패 · 옛 분석) 화면용 미리보기 메시가 없다. 원본으로 넘어가지 않는다. 운영자가 다시 분석하면 생긴다 */
export const previewUnavailable = () =>
  new ApiError(
    HttpStatus.CONFLICT,
    'PREVIEW_UNAVAILABLE',
    '화면용 미리보기가 없습니다',
  );

/** 고객이 직접 올리지 않은 모델(말로 만든 결과 · 작품 복사본)의 원본을 받으려 할 때 */
export const fileDownloadNotAllowed = () =>
  new ApiError(
    HttpStatus.FORBIDDEN,
    'FILE_DOWNLOAD_NOT_ALLOWED',
    '직접 올린 파일만 원본을 받을 수 있습니다',
  );
