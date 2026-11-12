// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FinalizeStatus, finalizeStatusKind } from './finalize-status';

const NOTICE =
  '운영자가 확인 중입니다. 확인이 끝나면 견적 결과를 안내해 드려요.';

afterEach(cleanup);

describe('FinalizeStatus', () => {
  it('예상 납기가 희망 수령일보다 늦어 검토하면 빠른 희망 수령일 태그를 표시한다', () => {
    render(
      <FinalizeStatus
        summary={{ allReady: true, hasNote: false, text: '준비됨' }}
        review={{ notice: NOTICE, itemNos: new Set() }}
        dueDateReview
      />,
    );
    expect(screen.getByText('빠른 희망 수령일')).toBeTruthy();
  });
  it('준비되지 않은 파일이 있으면 파일 준비 상태를 보인다', () => {
    render(
      <FinalizeStatus
        summary={{
          allReady: false,
          hasNote: true,
          text: '준비된 파일 1 / 2 · 분석이 끝날 때까지 기다려주세요',
        }}
        review={null}
      />,
    );
    const status = screen.getByRole('status');
    expect(status.textContent).toBe(
      '준비된 파일 1 / 2 · 분석이 끝날 때까지 기다려주세요',
    );
    expect(status.className).not.toContain('sr-only');
  });

  it('모두 준비됐으면 견적 받기가 켜져 있어 읽는 사람에게만 알린다', () => {
    render(
      <FinalizeStatus
        summary={{ allReady: true, hasNote: false, text: '준비된 파일 2 / 2' }}
        review={null}
      />,
    );
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('준비된 파일 2 / 2');
    expect(status.className).toContain('sr-only');
  });

  it('이대로 받으면 운영자 확인으로 가면 그 안내와 서버 문구만 보인다', () => {
    render(
      <FinalizeStatus
        summary={{ allReady: true, hasNote: false, text: '준비된 파일 2 / 2' }}
        review={{ notice: NOTICE, itemNos: new Set([2]) }}
      />,
    );
    const status = screen.getByRole('status');
    expect(status.textContent).toBe(
      `이대로 받으면 운영자 확인이 필요해요제작 조건 확인${NOTICE}`,
    );
  });

  it('붙인 사양서를 AI에게 보내지 않았으면 운영자 확인 안내에 할 일을 덧붙인다', () => {
    render(
      <FinalizeStatus
        summary={{ allReady: true, hasNote: false, text: '준비된 파일 2 / 2' }}
        review={{ notice: NOTICE, itemNos: new Set([2]) }}
        specNote="AI 대화로 사양서를 먼저 보내주세요."
      />,
    );
    expect(screen.getByRole('status').textContent).toBe(
      `이대로 받으면 운영자 확인이 필요해요사양서 확인제작 조건 확인${NOTICE}AI 대화로 사양서를 먼저 보내주세요.`,
    );
  });

  it('견적 받기를 눌렀는데 판정을 못 받았으면 한 번 더 누르면 받는다고 알린다', () => {
    render(
      <FinalizeStatus
        summary={{ allReady: true, hasNote: false, text: '준비된 파일 2 / 2' }}
        review={null}
        checkFailed
      />,
    );
    expect(screen.getByRole('status').textContent).toBe(
      '확인하지 못했어요. 한 번 더 누르면 바로 받아요.',
    );
  });

  it('모두 준비돼도 알릴 말(확인 실패 안내)이 있으면 보인다', () => {
    render(
      <FinalizeStatus
        summary={{
          allReady: true,
          hasNote: true,
          text: '준비된 파일 1 / 1 · 분석 상태를 확인하지 못한 파일은 견적을 받을 때 다시 확인해요',
        }}
        review={null}
      />,
    );
    expect(screen.getByRole('status').className).not.toContain('sr-only');
  });

  it('좁은 화면에서 아래 바를 접으면 운영자 확인 제목만 보이고 설명은 읽는 사람에게만 남긴다', () => {
    render(
      <FinalizeStatus
        summary={{ allReady: true, hasNote: false, text: '준비된 파일 2 / 2' }}
        review={{ notice: NOTICE, itemNos: new Set([2]) }}
        compact
      />,
    );
    expect(screen.getByRole('status').textContent).toBe(
      `이대로 받으면 운영자 확인이 필요해요제작 조건 확인${NOTICE}`,
    );
    const title = screen.getByText('이대로 받으면 운영자 확인이 필요해요');
    expect(title.nextElementSibling?.nextElementSibling?.className).toContain(
      'max-lg:sr-only',
    );
  });

  it('서버 문구가 없으면 제목만 보인다', () => {
    render(
      <FinalizeStatus
        summary={{ allReady: true, hasNote: false, text: '준비된 파일 1 / 1' }}
        review={{ notice: null, itemNos: new Set() }}
      />,
    );
    expect(screen.getByRole('status').textContent).toBe(
      '이대로 받으면 운영자 확인이 필요해요추가 확인',
    );
  });

  it('아래 바 자리를 정하는 className을 받는다', () => {
    render(
      <FinalizeStatus
        summary={{ allReady: false, hasNote: true, text: '준비된 파일 1 / 2' }}
        review={null}
        className="lg:row-start-3"
      />,
    );
    expect(screen.getByRole('status').className).toContain('lg:row-start-3');
  });
});

describe('finalizeStatusKind', () => {
  const ready = { allReady: true, hasNote: false, text: '준비된 파일 2 / 2' };
  const waiting = { allReady: false, hasNote: true, text: '준비된 파일 1 / 2' };

  it('운영자 확인이면 상자, 할 일 · 확인 실패가 있으면 글, 모두 준비되고 알릴 말이 없으면 읽는 사람에게만', () => {
    expect(
      finalizeStatusKind(ready, { notice: NOTICE, itemNos: new Set() }),
    ).toBe('review');
    expect(finalizeStatusKind(waiting, null)).toBe('text');
    expect(finalizeStatusKind(ready, null, true)).toBe('text');
    expect(finalizeStatusKind({ ...ready, hasNote: true }, null)).toBe('text');
    expect(finalizeStatusKind(ready, null)).toBe('quiet');
  });
});

it('여러 확인 사유를 각각의 태그로 보인다', () => {
  render(
    <FinalizeStatus
      summary={{ allReady: true, hasNote: false, text: '' }}
      review={{ notice: null, itemNos: new Set([1]) }}
      dueDateReview
      specNote="사양서를 확인해요"
    />,
  );
  expect(
    screen.getByRole('list', { name: '운영자 확인 사유' }).children,
  ).toHaveLength(3);
});
