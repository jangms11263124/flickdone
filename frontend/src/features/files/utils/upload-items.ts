import type { UploadStage } from './upload-model-file';

/**
 * rejected: 올리기 전에 걸러짐(형식·크기) · waiting: 차례를 기다림 · done: 서버 확인까지 끝남 · failed: 실패.
 * 나머지는 올리는 중의 단계 (upload-model-file.ts)
 */
export type UploadStatus =
  'rejected' | 'waiting' | UploadStage | 'done' | 'failed';

export type UploadItem = {
  /** 화면 안에서만 쓰는 키. 같은 파일을 두 번 올려도 따로 센다 */
  key: string;
  name: string;
  sizeBytes: number;
  status: UploadStatus;
  /** 저장소로 보낸 비율 (0 ~ 1) */
  progress: number;
  /** 서버 파일 ID. done일 때만 있다 */
  fileId: string | null;
  /** rejected · failed · retrying일 때 고객 안내 문구 */
  message: string | null;
};

export type UploadAction =
  | { type: 'add'; items: UploadItem[] }
  | { type: 'update'; key: string; patch: Partial<Omit<UploadItem, 'key'>> }
  | { type: 'remove'; keys: string[] };

export function uploadItemsReducer(
  items: UploadItem[],
  action: UploadAction,
): UploadItem[] {
  switch (action.type) {
    case 'add':
      return [...items, ...action.items];
    case 'update':
      return items.map((item) =>
        item.key === action.key ? { ...item, ...action.patch } : item,
      );
    case 'remove':
      return items.filter((item) => !action.keys.includes(item.key));
  }
}

const IN_PROGRESS: ReadonlySet<UploadStatus> = new Set([
  'waiting',
  'sending',
  'finishing',
  'retrying',
]);

export function isUploading(item: UploadItem) {
  return IN_PROGRESS.has(item.status);
}

export function isProblem(item: UploadItem) {
  return item.status === 'rejected' || item.status === 'failed';
}

/** 화면이 다음으로 넘어갈지 정하는 요약. fileIds는 고객이 올린 순서 그대로 */
export function summarizeUploads(items: UploadItem[]) {
  return {
    busy: items.some(isUploading),
    problemCount: items.filter(isProblem).length,
    fileIds: items.flatMap((item) =>
      item.status === 'done' && item.fileId ? [item.fileId] : [],
    ),
  };
}
