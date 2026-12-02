// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import { apiError, fakeBackend, json } from '@/lib/api/test-backend';
import {
  cleanStem,
  RenameButton,
  RenameFileButton,
  renameProblem,
} from './rename-file';

beforeEach(() => setAccessToken('token'));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const open = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name: `${name} 이름 바꾸기` }));
const nameInput = () =>
  screen.getByRole('textbox', { name: '새 이름' }) as HTMLInputElement;

describe('renameProblem (서버와 같은 규칙)', () => {
  it('빈 이름 · 100자 넘는 이름 · 금지 글자를 거절한다', () => {
    expect(renameProblem('  ')).toBe('이름을 적어주세요.');
    expect(renameProblem('가'.repeat(101))).toBe(
      '이름은 100자까지 쓸 수 있어요.',
    );
    expect(renameProblem('a/b')).toContain('쓸 수 없어요');
    expect(renameProblem('우리 집 고양이')).toBeNull();
  });
});

describe('cleanStem (5차 QA 4번)', () => {
  it('앞뒤 공백을 지우고 이어진 띄어쓰기를 한 칸으로 줄인다', () => {
    expect(cleanStem('  우리   집  고양이 ')).toBe('우리 집 고양이');
    expect(cleanStem('cover')).toBe('cover');
  });
});

describe('RenameFileButton (4차 QA 8번)', () => {
  it('연필만 보이고, 누르면 확장자를 뺀 이름을 고쳐 서버에 저장한다', async () => {
    const calls = fakeBackend({
      'PATCH /api/v1/files/fil_1': () =>
        json(200, { fileId: 'fil_1', fileName: 'cover_v2.stl' }),
    });
    const onRenamed = vi.fn();
    render(
      <RenameFileButton
        name="cover.stl"
        fileId="fil_1"
        onRenamed={onRenamed}
      />,
    );
    // 글자 없이 아이콘만 둔다
    expect(
      screen.getByRole('button', { name: 'cover.stl 이름 바꾸기' }).textContent,
    ).toBe('');

    open('cover.stl');
    const dialog = await screen.findByRole('dialog', { name: '이름 바꾸기' });
    expect(nameInput().value).toBe('cover');
    expect(within(dialog).getByText('.stl')).toBeTruthy();

    fireEvent.change(nameInput(), { target: { value: ' cover_v2 ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '바꾸기' }));
    await waitFor(() => expect(onRenamed).toHaveBeenCalledWith('cover_v2.stl'));
    expect(calls[0]?.body).toEqual({ name: 'cover_v2' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('띄어쓰기를 여러 칸 적어도 한 칸으로 줄여 보낸다 (5차 QA 4번)', async () => {
    const calls = fakeBackend({
      'PATCH /api/v1/files/fil_1': () =>
        json(200, { fileId: 'fil_1', fileName: '우리 집 고양이.stl' }),
    });
    render(
      <RenameFileButton name="cover.stl" fileId="fil_1" onRenamed={vi.fn()} />,
    );
    open('cover.stl');
    const dialog = await screen.findByRole('dialog', { name: '이름 바꾸기' });
    fireEvent.change(nameInput(), { target: { value: '우리   집    고양이' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '바꾸기' }));
    await waitFor(() =>
      expect(calls[0]?.body).toEqual({ name: '우리 집 고양이' }),
    );
  });

  it('쓸 수 없는 이름은 보내지 않고 칸 아래에 알린다', async () => {
    const calls = fakeBackend({});
    render(
      <RenameFileButton name="cover.stl" fileId="fil_1" onRenamed={vi.fn()} />,
    );
    open('cover.stl');
    await screen.findByRole('dialog', { name: '이름 바꾸기' });
    fireEvent.change(nameInput(), { target: { value: 'a:b' } });
    fireEvent.click(screen.getByRole('button', { name: '바꾸기' }));
    expect(await screen.findByText(/쓸 수 없어요/)).toBeTruthy();
    expect(nameInput().getAttribute('aria-invalid')).toBe('true');
    expect(calls).toHaveLength(0);
  });

  it('저장하지 못하면 창 안에 알리고 창을 닫지 않는다', async () => {
    fakeBackend({
      'PATCH /api/v1/files/fil_1': () => apiError(410, 'FILE_DELETED'),
    });
    const onRenamed = vi.fn();
    render(
      <RenameFileButton
        name="cover.stl"
        fileId="fil_1"
        onRenamed={onRenamed}
      />,
    );
    open('cover.stl');
    await screen.findByRole('dialog', { name: '이름 바꾸기' });
    fireEvent.change(nameInput(), { target: { value: 'new' } });
    fireEvent.click(screen.getByRole('button', { name: '바꾸기' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      '지운 파일이라 이름을 바꿀 수 없어요.',
    );
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(onRenamed).not.toHaveBeenCalled();
  });

  it('이름을 바꾸지 않았으면 보내지 않고 닫는다', async () => {
    const onRename = vi.fn(async () => undefined);
    render(<RenameButton name="아기 고양이 피규어" onRename={onRename} />);
    open('아기 고양이 피규어');
    await screen.findByRole('dialog', { name: '이름 바꾸기' });
    fireEvent.click(screen.getByRole('button', { name: '바꾸기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onRename).not.toHaveBeenCalled();
  });
});
