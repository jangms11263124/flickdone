// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import type { UploadItem } from '../utils/upload-items';
import { UploadChips } from './upload-chips';

afterEach(cleanup);

const item = (key: string, name: string): UploadItem => ({
  key,
  name,
  sizeBytes: 1024,
  status: 'done',
  progress: 1,
  fileId: `fil_${key}`,
  message: null,
});

function Chips({ initial }: Readonly<{ initial: UploadItem[] }>) {
  const [items, setItems] = useState(initial);
  return (
    <UploadChips
      items={items}
      selectedKey={null}
      onSelect={vi.fn()}
      onRemove={(key) => setItems((prev) => prev.filter((i) => i.key !== key))}
    />
  );
}

describe('UploadChips', () => {
  it('미리보기 칩은 확장자를 빼고 원본 이름은 화면 읽기에 제공한다', () => {
    render(<Chips initial={[item('a', 'part.STL')]} />);
    expect(screen.getByTitle('part').textContent).toBe('part');
    expect(screen.getByRole('button', { name: 'part.STL 올림' })).toBeTruthy();
  });
  it('고르기만 한 칩은 연필로 이름을 화면에서 바꾸고 확장자는 그대로 둔다 (4차 QA 8번)', async () => {
    const onRenamed = vi.fn();
    render(
      <UploadChips
        items={[{ ...item('a', 'part.STL'), status: 'selected', fileId: null }]}
        selectedKey={null}
        onSelect={vi.fn()}
        onRemove={vi.fn()}
        onRenamed={onRenamed}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'part.STL 이름 바꾸기' }),
    );
    fireEvent.change(await screen.findByRole('textbox', { name: '새 이름' }), {
      target: { value: 'bracket' },
    });
    fireEvent.click(screen.getByRole('button', { name: '바꾸기' }));
    await waitFor(() =>
      expect(onRenamed).toHaveBeenCalledWith('a', 'bracket.stl'),
    );
  });
  it('칩을 빼면 포커스를 뒤 칩, 없으면 앞 칩으로 옮긴다 (S15P31D110-344)', () => {
    render(
      <Chips
        initial={[item('a', 'a.stl'), item('b', 'b.stl'), item('c', 'c.stl')]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'b.stl 빼기' }));
    expect(document.activeElement?.getAttribute('aria-label')).toContain(
      'c.stl',
    );

    fireEvent.click(screen.getByRole('button', { name: 'c.stl 빼기' }));
    expect(document.activeElement?.getAttribute('aria-label')).toContain(
      'a.stl',
    );
  });

  it('칩 · 빼기는 누르는 자리 44px이고, 빼기는 고르기 버튼을 덮지 않는다', () => {
    render(<Chips initial={[item('a', 'a.stl')]} />);

    expect(screen.getAllByRole('listitem')[0].className).toContain('h-11');
    const remove = screen.getByRole('button', { name: 'a.stl 빼기' });
    expect(remove.className).toContain('w-11');
    expect(remove.className).not.toContain('after:');
  });

  it('칩이 많아도 두 줄로 감싸지 않고 한 줄로 옆으로 민다. 파일 추가는 칩 줄에 두지 않는다 (S15P31D110-370)', () => {
    render(
      <Chips
        initial={[item('a', 'a.stl'), item('b', 'b.stl'), item('c', 'c.stl')]}
      />,
    );

    const list = screen.getByRole('list', { name: '올린 파일' });
    expect(list.className).toContain('overflow-x-auto');
    expect(list.className).not.toContain('flex-wrap');
    expect(screen.queryByRole('button', { name: '파일 추가' })).toBeNull();
  });
});
