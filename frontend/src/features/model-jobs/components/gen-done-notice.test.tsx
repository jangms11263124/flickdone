// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModelVersion } from '../utils/model-versions';
import { jobResult, succeededJob } from '../utils/test-model-job';
import { GenDoneNotice } from './gen-done-notice';

afterEach(cleanup);

const versions: ModelVersion[] = [
  { job: succeededJob(), base: null },
  {
    job: succeededJob(
      { jobId: 'mjb_2', finishedAt: null },
      jobResult({
        dfmPreview: { verdict: 'FAIL', unmeasured: [], checks: [] },
      }),
    ),
    base: 0,
  },
];

describe('GenDoneNotice', () => {
  it('알릴 것이 없어도 빈 알림 칸을 둬, 생길 때 같은 칸이 바뀐다', () => {
    const props = {
      name: '아기 고양이 키링',
      versions,
      onView: vi.fn(),
      onDismiss: vi.fn(),
    };
    const { rerender } = render(<GenDoneNotice {...props} index={null} />);
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('');
    expect(screen.queryByRole('button')).toBeNull();

    rerender(<GenDoneNotice {...props} index={0} />);
    expect(screen.getByRole('status')).toBe(status);
    expect(status.textContent).toContain('다 만들었어요');
  });

  it('처음 모양: "이름을 다 만들었어요" · 걸린 시간 · 판정 한 줄, 보기 · 닫기', () => {
    const onView = vi.fn();
    const onDismiss = vi.fn();
    render(
      <GenDoneNotice
        name="아기 고양이 키링"
        versions={versions}
        index={0}
        onView={onView}
        onDismiss={onDismiss}
      />,
    );

    const notice = screen.getByRole('region', {
      name: '아기 고양이 키링을 다 만들었어요',
    });
    expect(notice.textContent).toContain('2분 8초 · 출력할 수 있는 모양이에요');
    // 화면 읽기 프로그램에는 늘 있는 알림 칸으로 알린다
    expect(screen.getByRole('status').textContent).toBe(
      '아기 고양이 키링을 다 만들었어요. 2분 8초 · 출력할 수 있는 모양이에요',
    );
    fireEvent.click(screen.getByRole('button', { name: '보기' }));
    fireEvent.click(screen.getByRole('button', { name: '알림 닫기' }));
    expect(onView).toHaveBeenCalledOnce();
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it('수정이면 수정 이름을 붙이고, 시간을 모르면 판정만', () => {
    render(
      <GenDoneNotice
        name="아기 고양이 키링"
        versions={versions}
        index={1}
        onView={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    const notice = screen.getByRole('region', {
      name: '아기 고양이 키링 수정 1을 다 만들었어요',
    });
    expect(notice.textContent).toContain('견적 단계에서 다시 확인해요');
    expect(notice.textContent).not.toContain('초');
  });
});
