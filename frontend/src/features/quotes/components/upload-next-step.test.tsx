// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { UploadNextStep } from './upload-next-step';

afterEach(cleanup);

it('선택한 파일과 거부된 파일이 섞이면 제외할 파일 수를 안내하고 계속한다', () => {
  const onNext = vi.fn();
  render(
    <UploadNextStep
      creating={false}
      createError={null}
      busy={false}
      doneCount={0}
      selectedCount={1}
      problemCount={1}
      onNext={onNext}
      onRetryCreate={vi.fn()}
    />,
  );
  expect(screen.getByText('올리지 못한 1개는 빼고 만들어요')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '선택한 파일로 계속' }));
  expect(onNext).toHaveBeenCalledOnce();
});

it('검증을 통과한 선택 파일이 없으면 다음 단계를 막는다', () => {
  render(
    <UploadNextStep
      creating={false}
      createError={null}
      busy={false}
      doneCount={0}
      selectedCount={0}
      problemCount={1}
      onNext={vi.fn()}
      onRetryCreate={vi.fn()}
    />,
  );
  expect(
    (
      screen.getByRole('button', {
        name: '제작 조건 고르기',
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
});
