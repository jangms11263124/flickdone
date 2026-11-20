import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api';
import {
  emailsOf,
  modelFileProblem,
  saveFailure,
  validateDemoForm,
} from './master-mode-form';

describe('마스터 모드 설정 칸', () => {
  it('이메일은 줄 · 쉼표로 나누고 소문자로 맞춘다', () => {
    expect(emailsOf(' A@x.com\n\nb@x.com, c@x.com ')).toEqual([
      'a@x.com',
      'b@x.com',
      'c@x.com',
    ]);
  });

  it('이름 · 초 · 이메일을 검사한다', () => {
    expect(
      validateDemoForm({ subjectKo: ' ', delaySeconds: '3', emails: '' }),
    ).toEqual({
      subjectKo: '보일 이름을 입력해주세요.',
      delaySeconds: '5~600초 사이 정수로 입력해주세요.',
      emails: '고객 이메일을 1개 이상 입력해주세요.',
    });
    expect(
      validateDemoForm({
        subjectKo: '자동차',
        delaySeconds: '60',
        emails: 'a@x.com',
      }),
    ).toEqual({});
  });

  it('STL만, 50MB까지 올린다', () => {
    expect(modelFileProblem(new File(['x'], 'car.obj'))).toBe(
      'mm 단위 STL 파일만 올릴 수 있어요.',
    );
    expect(modelFileProblem(new File(['x'], 'car.STL'))).toBeNull();
  });

  it('고객이 아닌 이메일 · 켤 수 없음을 알아듣게 알린다', () => {
    expect(
      saveFailure(
        new ApiError(400, 'VALIDATION_FAILED', 'x', {
          fields: [{ path: 'customerEmails.0', reason: 'x' }],
        }),
      ),
    ).toBe('고객 계정 이메일이 아닌 줄이 있어요.');
    expect(saveFailure(new ApiError(409, 'MASTER_MODE_NOT_READY', 'x'))).toBe(
      '아직 켤 수 없어요. 아래 안내를 먼저 확인해주세요.',
    );
  });
});
