// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UploadItem } from '../utils/upload-items';
import { UploadList } from './upload-list';

afterEach(cleanup);

function item(status: UploadItem['status'], message: string | null = null) {
  return {
    key: status,
    name: `${status}.stl`,
    sizeBytes: 2048,
    status,
    progress: 0,
    fileId: status === 'done' ? 'fil_1' : null,
    message,
  } satisfies UploadItem;
}

function renderList(items: UploadItem[], disabled = false) {
  const handlers = { onRetry: vi.fn(), onRemove: vi.fn() };
  render(<UploadList items={items} {...handlers} disabled={disabled} />);
  return handlers;
}

/** 문구가 있는 아랫줄 (aria-live 문단의 부모) */
function messageRow(text: string) {
  const row = screen.getByText(text).closest('[aria-live]')?.parentElement;
  if (!row) throw new Error(`문구 줄이 없음: ${text}`);
  return row;
}

/** 문구 줄이 숨었는지 (aria-live 문단은 늘 있고, 감싼 줄을 숨긴다) */
function messageRowHidden() {
  const live = screen.getByRole('listitem').querySelector('[aria-live]');
  return live?.parentElement?.classList.contains('hidden');
}

describe('UploadList', () => {
  it('실패하면 다시 시도를 에러 문구와 같은 줄에, 빼기는 윗줄에 둔다', () => {
    const handlers = renderList([item('failed', '파일을 보내지 못했어요.')]);

    const retry = within(messageRow('파일을 보내지 못했어요.')).getByRole(
      'button',
      { name: '다시 시도' },
    );
    expect(retry.dataset.size).toBe('sm');
    expect(retry.dataset.variant).toBe('soft');

    const remove = screen.getByRole('button', { name: 'failed.stl 빼기' });
    expect(remove.dataset.size).toBe('icon-sm');
    expect(
      within(messageRow('파일을 보내지 못했어요.')).queryByRole('button', {
        name: 'failed.stl 빼기',
      }),
    ).toBeNull();

    retry.click();
    remove.click();
    expect(handlers.onRetry).toHaveBeenCalledWith('failed');
    expect(handlers.onRemove).toHaveBeenCalledWith('failed');
  });

  it('두 문장 문구도 문장마다 줄을 바꾸지 않고 한 줄로 이어 쓴다', () => {
    const text = '저장하는 중 문제가 생겼어요. 잠시 후 다시 시도해주세요.';
    renderList([item('failed', text)]);

    const live = screen.getByText(text);
    expect(live.hasAttribute('aria-live')).toBe(true);
    expect(live.querySelector('br')).toBeNull();
  });

  it('재시도 대기는 저절로 다시 하므로 문구만 두고 버튼이 없다', () => {
    renderList([item('retrying', '3초 뒤 다시 시도해요.')]);

    expect(screen.getByText('3초 뒤 다시 시도해요.')).toBeTruthy();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(
      screen.getByRole('button', { name: 'retrying.stl 빼기' }),
    ).toBeTruthy();
  });

  it('거절된 파일은 문구만 두고 다시 시도 버튼이 없다', () => {
    renderList([item('rejected', 'STL · OBJ 파일만 올릴 수 있어요.')]);

    expect(screen.getByText('STL · OBJ 파일만 올릴 수 있어요.')).toBeTruthy();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(
      screen.getByRole('button', { name: 'rejected.stl 빼기' }),
    ).toBeTruthy();
  });

  it('완료는 배지 없이 이름 · 용량과 빼기만 두고, 문구 줄은 숨긴다 (올림은 화면 읽기에만)', () => {
    renderList([item('done')]);

    const done = screen.getByText('올림');
    expect(done.classList.contains('sr-only')).toBe(true);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(messageRowHidden()).toBe(true);
  });

  it('실패 · 거절 카드만 빨간 테두리를 두고, 재시도 대기 · 완료는 기본 테두리다', () => {
    renderList([
      item('failed', '실패했어요.'),
      item('rejected', '거절했어요.'),
      item('retrying', '기다려요.'),
      item('done'),
    ]);

    const red = screen
      .getAllByRole('listitem')
      .filter((li) => li.classList.contains('border-danger'))
      .map((li) => li.dataset.status);
    expect(red).toEqual(['failed', 'rejected']);
  });

  it('실패 문구가 비어도 다시 시도 버튼은 남긴다', () => {
    renderList([item('failed')]);

    expect(screen.getByRole('button', { name: '다시 시도' })).toBeTruthy();
    expect(messageRowHidden()).toBe(false);
  });

  it('목록을 잠그면 모든 버튼을 끄고, 빼기 · 다시 시도는 원이나 회색을 채우지 않고 흐리게만 한다', () => {
    renderList(
      [item('failed', '실패했어요.'), item('retrying', '기다려요.')],
      true,
    );

    for (const button of screen.getAllByRole('button')) {
      expect(button.hasAttribute('disabled')).toBe(true);
    }
    for (const name of ['failed.stl 빼기', '다시 시도']) {
      const classes = screen.getByRole('button', { name }).className.split(' ');
      expect(classes).toContain('disabled:opacity-60');
      expect(classes).not.toContain('disabled:bg-disabled');
    }
  });
});
