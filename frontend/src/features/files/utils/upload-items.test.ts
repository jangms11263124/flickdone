import { describe, expect, it } from 'vitest';
import {
  summarizeUploads,
  uploadItemsReducer,
  type UploadItem,
  type UploadStatus,
} from './upload-items';

function item(
  key: string,
  status: UploadStatus,
  fileId: string | null = null,
): UploadItem {
  return {
    key,
    name: `${key}.stl`,
    sizeBytes: 1,
    status,
    progress: 0,
    fileId,
    message: null,
  };
}

describe('uploadItemsReducer', () => {
  it('더하기 · 바꾸기 · 빼기', () => {
    let items = uploadItemsReducer([], {
      type: 'add',
      items: [item('a', 'waiting'), item('b', 'waiting')],
    });
    items = uploadItemsReducer(items, {
      type: 'update',
      key: 'a',
      patch: { status: 'sending', progress: 0.4 },
    });
    expect(items[0]).toMatchObject({ status: 'sending', progress: 0.4 });
    expect(items[1]?.status).toBe('waiting');

    items = uploadItemsReducer(items, { type: 'remove', keys: ['a'] });
    expect(items.map((i) => i.key)).toEqual(['b']);
  });
});

describe('summarizeUploads', () => {
  it('올리는 중인 파일이 있으면 busy', () => {
    for (const status of [
      'waiting',
      'sending',
      'finishing',
      'retrying',
    ] as const) {
      expect(summarizeUploads([item('a', status)]).busy).toBe(true);
    }
    expect(summarizeUploads([item('a', 'done', 'fil_1')]).busy).toBe(false);
  });

  it('걸러졌거나 실패한 파일 수를 세고, 끝난 파일 ID는 올린 순서대로', () => {
    const summary = summarizeUploads([
      item('a', 'done', 'fil_2'),
      item('b', 'rejected'),
      item('c', 'failed'),
      item('d', 'done', 'fil_1'),
    ]);

    expect(summary).toEqual({
      selectedCount: 0,
      busy: false,
      problemCount: 2,
      fileIds: ['fil_2', 'fil_1'],
    });
  });

  it('빈 목록은 다음으로 넘어갈 파일이 없다', () => {
    expect(summarizeUploads([])).toEqual({
      selectedCount: 0,
      busy: false,
      problemCount: 0,
      fileIds: [],
    });
  });
});
