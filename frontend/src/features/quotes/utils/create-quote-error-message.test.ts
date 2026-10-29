import { describe, expect, it } from 'vitest';
import { ApiError, NETWORK_ERROR } from '@/lib/api';
import { uploadErrorMessage } from '@/features/files/utils/upload-error-message';
import { createQuoteErrorMessage } from './create-quote-error-message';

describe('createQuoteErrorMessage', () => {
  it('호출 제한은 사유(details.reason)에 맞춰 안내한다', () => {
    const limited = (reason?: string) =>
      createQuoteErrorMessage(
        new ApiError(429, 'RATE_LIMITED', '', reason ? { reason } : {}),
      );

    expect(limited('DRAFT_LIMIT')).toBe(
      '만들던 견적이 너무 많아 새 견적을 만들 수 없어요.',
    );
    expect(limited('GUEST_DRAFT_LIMIT')).toBe(
      '비회원은 견적을 20개까지 만들 수 있어요. 로그인하면 더 만들 수 있어요.',
    );
    expect(limited('DAILY_QUOTE_LIMIT')).toBe(
      '오늘 만들 수 있는 견적 수를 넘었어요. 내일 다시 시도해주세요.',
    );
    expect(limited()).toBe(
      '요청이 많아 잠시 멈췄어요. 잠시 후 다시 시도해주세요.',
    );
  });

  it('파일 문제와 연결 실패, 그 밖의 오류', () => {
    expect(createQuoteErrorMessage(new ApiError(422, 'FILE_INVALID', ''))).toBe(
      '견적에 넣을 수 없는 파일이 있어요. 파일을 다시 올려주세요.',
    );
    expect(createQuoteErrorMessage(new ApiError(0, NETWORK_ERROR, ''))).toBe(
      '서버에 연결할 수 없어요. 연결을 확인하고 다시 시도해주세요.',
    );
    expect(createQuoteErrorMessage(new Error('boom'))).toBe(
      '견적을 만들지 못했어요. 잠시 후 다시 시도해주세요.',
    );
  });
});

describe('uploadErrorMessage', () => {
  it('서버 오류 코드를 고객 문구로, 모르는 오류는 다시 시도 안내', () => {
    expect(uploadErrorMessage(new ApiError(413, 'FILE_TOO_LARGE', ''))).toBe(
      '파일당 100MB까지 올릴 수 있어요.',
    );
    expect(
      uploadErrorMessage(new ApiError(403, 'STORAGE_UPLOAD_FAILED', '')),
    ).toBe('파일을 보내지 못했어요. 다시 시도해주세요.');
    expect(uploadErrorMessage(new ApiError(500, 'INTERNAL', ''))).toBe(
      '파일을 올리지 못했어요. 다시 시도해주세요.',
    );
    // 비회원 파일 상한은 로그인 안내와 함께, 그 밖의 호출 제한은 공통 문구로
    expect(
      uploadErrorMessage(
        new ApiError(429, 'RATE_LIMITED', '', { reason: 'GUEST_FILE_LIMIT' }),
      ),
    ).toBe(
      '비회원은 파일을 20개까지 올릴 수 있어요. 로그인하면 더 올릴 수 있어요.',
    );
    expect(uploadErrorMessage(new ApiError(429, 'RATE_LIMITED', ''))).toBe(
      '요청이 많아 잠시 멈췄어요. 잠시 후 다시 시도해주세요.',
    );
    // Object.prototype의 이름과 같은 코드도 기본 문구로
    expect(uploadErrorMessage(new ApiError(500, 'constructor', ''))).toBe(
      '파일을 올리지 못했어요. 다시 시도해주세요.',
    );
  });
});
