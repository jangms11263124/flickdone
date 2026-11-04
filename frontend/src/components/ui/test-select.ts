import { fireEvent, screen } from '@testing-library/react';
import { vi } from 'vitest';

/**
 * 테스트용: Radix Select가 부르는데 jsdom에 없는 DOM 기능(scrollIntoView · 포인터 캡처)을 빈 함수로 채운다.
 * 테스트 파일마다 jsdom이 따로라 Select를 쓰는 테스트 파일 맨 위에서 한 번 부른다
 */
export function fillSelectDom() {
  const proto = Element.prototype as Partial<Element>;
  proto.scrollIntoView ??= vi.fn();
  proto.hasPointerCapture ??= vi.fn(() => false);
  proto.releasePointerCapture ??= vi.fn();
}

/** 테스트용: 선택 상자를 눌러 열고 이름이 name인 항목을 누른다 (휴대폰에서 손가락으로 고르듯 click으로) */
export function chooseOption(trigger: HTMLElement, name: string) {
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('option', { name }));
}

/** 테스트용: 선택 상자를 열어 항목 이름을 차례로 읽고 Esc로 닫는다 */
export function optionNames(trigger: HTMLElement): string[] {
  fireEvent.click(trigger);
  const names = screen
    .getAllByRole('option')
    .map((option) => option.textContent ?? '');
  fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
  return names;
}
