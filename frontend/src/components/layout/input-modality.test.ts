// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { installInputModality } from './input-modality';

const root = () => document.documentElement;
let uninstall: (() => void) | null = null;
afterEach(() => {
  uninstall?.();
  uninstall = null;
});

describe('installInputModality', () => {
  it('마우스 · 터치를 누르면 pointer, 키를 누르면 keyboard로 적는다', () => {
    uninstall = installInputModality(document);
    expect(root().dataset.input).toBeUndefined();

    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(root().dataset.input).toBe('pointer');

    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }),
    );
    expect(root().dataset.input).toBe('keyboard');
  });

  it('수정 키만 누른 것은 키보드로 보지 않는다', () => {
    uninstall = installInputModality(document);
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));

    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Control', bubbles: true }),
    );
    expect(root().dataset.input).toBe('pointer');
  });

  it('치우면 듣기를 멈추고 표시를 지운다', () => {
    const stop = installInputModality(document);
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    stop();

    expect(root().dataset.input).toBeUndefined();
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(root().dataset.input).toBeUndefined();
  });
});
