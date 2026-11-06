// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { ApiError, NETWORK_ERROR } from '@/lib/api';
import {
  checkSpecFile,
  readAttachedSpec,
  specErrorMessage,
  specEvidence,
  writeAttachedSpec,
} from './spec-file';
import { interpretResult } from './test-interpret';

const apiError = (status: number, code: string) =>
  new ApiError(status, code, code);

describe('checkSpecFile', () => {
  it.each([
    ['spec.pdf', null],
    ['도면.PNG', null],
    ['photo.jpeg', null],
    ['photo.jpg', null],
    ['model.stl', 'PDF · PNG · JPG 파일만 붙일 수 있어요.'],
    ['README', 'PDF · PNG · JPG 파일만 붙일 수 있어요.'],
  ])('%s → %s', (name, message) => {
    expect(checkSpecFile({ name, size: 10 })).toBe(message);
  });

  it('100MB를 넘거나 빈 파일이면 붙이지 않는다', () => {
    expect(checkSpecFile({ name: 'a.pdf', size: 100 * 1024 * 1024 })).toBe(
      null,
    );
    expect(checkSpecFile({ name: 'a.pdf', size: 100 * 1024 * 1024 + 1 })).toBe(
      '사양서는 100MB까지 붙일 수 있어요.',
    );
    expect(checkSpecFile({ name: 'a.pdf', size: 0 })).toBe(
      '빈 파일은 붙일 수 없어요.',
    );
  });
});

describe('specErrorMessage', () => {
  it.each([
    [
      apiError(400, 'UNSUPPORTED_FILE_FORMAT'),
      'PDF · PNG · JPG 파일만 붙일 수 있어요.',
    ],
    [apiError(413, 'FILE_TOO_LARGE'), '사양서는 100MB까지 붙일 수 있어요.'],
    [
      apiError(400, 'VALIDATION_FAILED'),
      '다른 견적에 붙인 사양서예요. 파일을 다시 골라주세요.',
    ],
    [
      apiError(410, 'FILE_DELETED'),
      '올린 시간이 지났어요. 파일을 다시 골라주세요.',
    ],
    [
      apiError(0, NETWORK_ERROR),
      '서버에 연결할 수 없어요. 연결을 확인하고 다시 시도해주세요.',
    ],
    [new Error('x'), '파일을 올리지 못했어요. 다시 시도해주세요.'],
  ])('%s → 고객 문구', (error, message) => {
    expect(specErrorMessage(error)).toBe(message);
  });
});

describe('readAttachedSpec · writeAttachedSpec', () => {
  afterEach(() => sessionStorage.clear());

  it('견적마다 이 탭에 적고 지운다. 모양이 다르면 없는 것으로 본다', () => {
    writeAttachedSpec('Q-1', { fileId: 'fil_s', name: 's.pdf', read: false });
    expect(readAttachedSpec('Q-1')).toEqual({
      fileId: 'fil_s',
      name: 's.pdf',
      read: false,
    });
    expect(readAttachedSpec('Q-2')).toBeNull();
    writeAttachedSpec('Q-1', null);
    expect(readAttachedSpec('Q-1')).toBeNull();
    sessionStorage.setItem('flickdone:spec-file:Q-3', '{"fileId":1}');
    expect(readAttachedSpec('Q-3')).toBeNull();
  });
});

describe('specEvidence', () => {
  it('쪽 번호가 있는 근거만 칸 키로 모은다 (고객 글 근거는 뺀다)', () => {
    const map = specEvidence(
      interpretResult({
        items: [
          {
            itemNo: 2,
            fields: { quantity: 20, materialCode: 'STD_WHITE' },
            evidence: {
              quantity: { quote: ' 수량 20 EA ', page: 1 },
              materialCode: { quote: '흰색' },
            },
          },
        ],
        common: {
          requestedDueDate: '2099-11-13',
          evidence: { requestedDueDate: { quote: '납기 11/13', page: 3 } },
        },
      }),
    );
    expect([...map]).toEqual([
      ['item:2:quantity', { page: 1, quote: '수량 20 EA' }],
      ['due', { page: 3, quote: '납기 11/13' }],
    ]);
    expect(specEvidence(null).size).toBe(0);
  });
});
