import { HttpStatus } from '@nestjs/common';
import { ApiError } from '../common/api-error';
import type { uploadedFiles } from '../db/schema';

type FileState = Pick<
  typeof uploadedFiles.$inferSelect,
  'deletedAt' | 'purgedAt' | 'status' | 'storageKey'
>;
export type FileProblem = 'FILE_DELETED' | 'FILE_NOT_READY' | 'FILE_INVALID';
/** ERD 1.9 판정 순서 그대로 */
const PROBLEMS = [
  ['FILE_DELETED', HttpStatus.GONE],
  ['FILE_NOT_READY', HttpStatus.CONFLICT],
  ['FILE_INVALID', HttpStatus.UNPROCESSABLE_ENTITY],
] as const;

/** 파일 하나를 업무에 쓸 수 있는지. 크기·형식으로 거절된 파일은 삭제 처리돼 있어 FILE_DELETED */
export function fileProblem(file: FileState): FileProblem | null {
  if (
    file.deletedAt ||
    file.purgedAt ||
    (file.status === 'UPLOADED' && !file.storageKey)
  )
    return 'FILE_DELETED';
  if (file.status === 'UPLOADING') return 'FILE_NOT_READY';
  return file.status === 'INVALID' ? 'FILE_INVALID' : null;
}

/**
 * 파일 여러 개를 쓰는 요청(견적 생성·미리보기·견적 받기·옵션 변경·구매·검토 승인·조정)에서 오류가 겹치면
 * 삭제 410 → 업로드 중 409 → 해석 불가 422 순서로, 같은 종류면 앞 항목을 알린다 (ERD 1.9).
 * 소유(404)·종류(400)는 부르는 쪽이 이보다 먼저 본다. 메시지·위치 정보는 부르는 쪽이 정한다
 */
export function firstFileProblem<T>(
  entries: readonly T[],
  fileOf: (entry: T) => FileState,
) {
  for (const [code, status] of PROBLEMS) {
    const entry = entries.find((e) => fileProblem(fileOf(e)) === code);
    if (entry !== undefined) return { entry, code, status };
  }
  return null;
}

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
