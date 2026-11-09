import { fileProblem, firstFileProblem } from './file-errors';

const file = (patch: Partial<Parameters<typeof fileProblem>[0]> = {}) => ({
  deletedAt: null,
  purgedAt: null,
  status: 'UPLOADED' as const,
  storageKey: 'files/a',
  ...patch,
});

describe('파일 오류 판정 (ERD 1.9, S15P31D110-274)', () => {
  it.each([
    ['정상', file(), null],
    ['삭제', file({ deletedAt: new Date() }), 'FILE_DELETED'],
    ['영구 삭제', file({ purgedAt: new Date() }), 'FILE_DELETED'],
    // complete가 선점하고 복사하는 동안은 UPLOADED인데 키가 없다
    ['복사 중', file({ storageKey: null }), 'FILE_NOT_READY'],
    // 크기·형식 거절은 INVALID이면서 삭제 처리돼 있다
    [
      '거절',
      file({ status: 'INVALID', deletedAt: new Date() }),
      'FILE_DELETED',
    ],
    [
      '업로드 중',
      file({ status: 'UPLOADING', storageKey: null }),
      'FILE_NOT_READY',
    ],
    ['해석 불가', file({ status: 'INVALID' }), 'FILE_INVALID'],
  ] as const)('%s → %s', (_, f, expected) => {
    expect(fileProblem(f)).toBe(expected);
  });

  it('겹치면 삭제 → 업로드 중 → 해석 불가 순서, 같은 종류면 앞 항목', () => {
    const entries = [
      { no: 1, f: file({ status: 'INVALID' }) },
      { no: 2, f: file({ status: 'UPLOADING', storageKey: null }) },
      { no: 3, f: file({ deletedAt: new Date() }) },
      { no: 4, f: file({ deletedAt: new Date() }) },
    ];
    const pick = (list: typeof entries) => {
      const found = firstFileProblem(list, (e) => e.f);
      return found && [found.entry.no, found.code, found.status];
    };
    expect(pick(entries)).toEqual([3, 'FILE_DELETED', 410]);
    expect(pick(entries.slice(0, 2))).toEqual([2, 'FILE_NOT_READY', 409]);
    expect(pick(entries.slice(0, 1))).toEqual([1, 'FILE_INVALID', 422]);
    expect(pick([{ no: 5, f: file() }])).toBeNull();
  });
});
