// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FinalizeStatus } from './finalize-status';

const NOTICE =
  '운영자가 확인 중입니다. 확인이 끝나면 견적 결과를 안내해 드려요.';

afterEach(cleanup);

describe('FinalizeStatus', () => {
  it('검토 대상이 아니면 파일 준비 상태를 보인다', () => {
    render(
      <FinalizeStatus
        summary={{ allReady: true, text: '준비된 파일 2 / 2' }}
        review={null}
      />,
    );
    expect(screen.getByRole('status').textContent).toBe('준비된 파일 2 / 2');
  });

  it('이대로 받으면 운영자 확인으로 가면 그 안내와 서버 문구만 보인다', () => {
    render(
      <FinalizeStatus
        summary={{ allReady: true, text: '준비된 파일 2 / 2' }}
        review={{ notice: NOTICE, itemNos: new Set([2]) }}
      />,
    );
    const status = screen.getByRole('status');
    expect(status.textContent).toBe(
      `이대로 받으면 운영자 확인이 필요해요${NOTICE}`,
    );
  });

  it('견적 받기를 눌렀는데 판정을 못 받았으면 한 번 더 누르면 받는다고 알린다', () => {
    render(
      <FinalizeStatus
        summary={{ allReady: true, text: '준비된 파일 2 / 2' }}
        review={null}
        checkFailed
      />,
    );
    expect(screen.getByRole('status').textContent).toBe(
      '확인하지 못했어요. 한 번 더 누르면 바로 받아요.',
    );
  });

  it('서버 문구가 없으면 제목만 보인다', () => {
    render(
      <FinalizeStatus
        summary={{ allReady: true, text: '준비된 파일 1 / 1' }}
        review={{ notice: null, itemNos: new Set() }}
      />,
    );
    expect(screen.getByRole('status').textContent).toBe(
      '이대로 받으면 운영자 확인이 필요해요',
    );
  });
});
