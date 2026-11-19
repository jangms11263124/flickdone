// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { BackofficeAuthCard } from './auth-card';

afterEach(cleanup);

const SUBTITLE = '관리자 계정으로 로그인하세요';

describe('BackofficeAuthCard', () => {
  it('안내가 없으면 제목 아래에 어느 계정으로 로그인하는지 알린다', () => {
    render(<BackofficeAuthCard>폼</BackofficeAuthCard>);

    expect(screen.getByRole('heading', { name: '관리자 로그인' })).toBeTruthy();
    expect(screen.getByText(SUBTITLE)).toBeTruthy();
  });

  it('방금 끝낸 일의 안내가 있으면 그 한 줄 자리에 안내를 두고, 문장 사이에서만 줄을 바꾼다', () => {
    render(
      <BackofficeAuthCard notice="비밀번호를 바꿨어요. 새 비밀번호로 로그인해주세요.">
        폼
      </BackofficeAuthCard>,
    );

    // 같은 말('로그인하세요')이 두 번 나오지 않게 기본 한 줄은 뺀다
    expect(screen.queryByText(SUBTITLE)).toBeNull();
    const first = screen.getByText('비밀번호를 바꿨어요.');
    const second = screen.getByText('새 비밀번호로 로그인해주세요.');
    expect(first.className).toContain('inline-block');
    expect(second.className).toContain('inline-block');
    // 화면 읽기 · 복사한 글은 문장 사이가 띄어져 있다
    expect(first.parentElement?.textContent?.trim()).toBe(
      '비밀번호를 바꿨어요. 새 비밀번호로 로그인해주세요.',
    );
  });
});
