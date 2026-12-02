// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChoiceChips } from './choice-chips';
import { ExampleChips } from './example-chips';

afterEach(cleanup);

describe('ExampleChips', () => {
  it('예시를 따옴표로 보이고, 누르면 따옴표 없는 글을 넘긴다', () => {
    const onPick = vi.fn();
    render(
      <ExampleChips
        label="눌러서 채우기"
        examples={['아기 고양이 키링, 40mm', '책상용 이어폰 거치대']}
        onPick={onPick}
      />,
    );

    expect(screen.getByRole('group', { name: '눌러서 채우기' })).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: '“아기 고양이 키링, 40mm”' }),
    );
    expect(onPick).toHaveBeenCalledWith('아기 고양이 키링, 40mm');
  });
});

function Materials({ disabled }: Readonly<{ disabled?: boolean }>) {
  const [value, setValue] = useState<'WHITE' | 'CLEAR' | null>(null);
  return (
    <>
      <ChoiceChips
        legend="재질"
        value={value}
        onValueChange={setValue}
        disabled={disabled}
        options={[
          {
            value: 'WHITE',
            label: '스탠다드 화이트',
            detail: '추천 · 202,675원',
          },
          { value: 'CLEAR', label: '투명', detail: '218,235원' },
        ]}
      />
      <p>고름: {value ?? '없음'}</p>
    </>
  );
}

describe('ChoiceChips', () => {
  it('하나만 고르는 라디오 묶음이고, 이름 아래 작은 글도 이름에 들어간다', () => {
    render(<Materials />);

    expect(screen.getByRole('group', { name: '재질' })).toBeTruthy();
    const white = screen.getByRole('radio', { name: /스탠다드 화이트/ });
    expect(white.closest('label')?.textContent).toContain('추천 · 202,675원');

    fireEvent.click(white);
    expect(screen.getByText('고름: WHITE')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: /투명/ }));
    expect(screen.getByText('고름: CLEAR')).toBeTruthy();
    expect((white as HTMLInputElement).checked).toBe(false);
  });

  it('잠기면 고를 수 없다', () => {
    render(<Materials disabled />);

    // fieldset이 막으므로 칸 자체의 disabled 속성 대신 :disabled로 본다
    expect(
      screen.getByRole('radio', { name: /투명/ }).matches(':disabled'),
    ).toBe(true);
  });
});
