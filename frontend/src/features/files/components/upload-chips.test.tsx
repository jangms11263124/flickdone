// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
      onAdd={vi.fn()}
    />
  );
}

describe('UploadChips', () => {
  it('칩을 빼면 포커스를 뒤 칩, 없으면 앞 칩으로 옮긴다 (S15P31D110-344)', () => {
    render(
      <Chips
        initial={[item('a', 'a.stl'), item('b', 'b.stl'), item('c', 'c.stl')]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'b.stl 빼기' }));
    expect(document.activeElement?.textContent).toContain('c.stl');

    fireEvent.click(screen.getByRole('button', { name: 'c.stl 빼기' }));
    expect(document.activeElement?.textContent).toContain('a.stl');
  });

  it('칩 · 빼기 · 파일 추가는 누르는 자리 44px이고, 빼기는 고르기 버튼을 덮지 않는다', () => {
    render(<Chips initial={[item('a', 'a.stl')]} />);

    expect(screen.getAllByRole('listitem')[0].className).toContain('h-11');
    const remove = screen.getByRole('button', { name: 'a.stl 빼기' });
    expect(remove.className).toContain('w-11');
    expect(remove.className).not.toContain('after:');
    expect(
      screen.getByRole('button', { name: '파일 추가' }).className,
    ).toContain('h-11');
  });
});
