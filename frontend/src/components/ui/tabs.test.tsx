// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { TabList, tabPanelProps } from './tabs';

afterEach(cleanup);

const TABS = [
  { value: 'chat', label: 'AI 대화' },
  { value: 'conditions', label: '제작 조건' },
] as const;

function Panel() {
  const [tab, setTab] = useState<'chat' | 'conditions'>('chat');
  return (
    <>
      <TabList
        id="t"
        label="탭"
        tabs={TABS}
        value={tab}
        onValueChange={setTab}
      />
      <div {...tabPanelProps('t', 'chat', tab === 'chat')}>대화 내용</div>
      <div {...tabPanelProps('t', 'conditions', tab === 'conditions')}>
        조건 내용
      </div>
    </>
  );
}

describe('TabList', () => {
  it('고른 탭만 선택 · 포커스 대상이고, 패널은 탭과 서로 이어진다', () => {
    render(<Panel />);
    const chat = screen.getByRole('tab', { name: 'AI 대화' });
    const conditions = screen.getByRole('tab', { name: '제작 조건' });

    expect(chat.getAttribute('aria-selected')).toBe('true');
    expect(chat.tabIndex).toBe(0);
    expect(conditions.getAttribute('aria-selected')).toBe('false');
    expect(conditions.tabIndex).toBe(-1);

    const panel = screen.getByRole('tabpanel');
    expect(panel.textContent).toBe('대화 내용');
    expect(chat.getAttribute('aria-controls')).toBe(panel.id);
    expect(panel.getAttribute('aria-labelledby')).toBe(chat.id);
  });

  it('누르면 그 탭 패널만 보인다', () => {
    render(<Panel />);
    fireEvent.click(screen.getByRole('tab', { name: '제작 조건' }));

    expect(screen.getByRole('tabpanel').textContent).toBe('조건 내용');
    expect(screen.getByText('대화 내용').hidden).toBe(true);
  });

  it('화살표 · Home · End로 옮기면 바로 그 탭을 고르고 포커스도 옮긴다 (끝에서 처음으로 돈다)', () => {
    render(<Panel />);
    const chat = screen.getByRole('tab', { name: 'AI 대화' });
    const conditions = screen.getByRole('tab', { name: '제작 조건' });

    fireEvent.keyDown(chat, { key: 'ArrowRight' });
    expect(conditions.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(conditions);

    fireEvent.keyDown(conditions, { key: 'ArrowRight' });
    expect(chat.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(chat);

    fireEvent.keyDown(chat, { key: 'End' });
    expect(document.activeElement).toBe(conditions);
    fireEvent.keyDown(conditions, { key: 'Home' });
    expect(document.activeElement).toBe(chat);
  });
});
