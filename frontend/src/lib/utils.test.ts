import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cn } from './utils';

// globals.css @theme에 있는 토큰 이름 (예: --text-label → label, --text-body-strong → body-strong).
// --text-label--line-height 같은 보조 값(-- 두 번)은 뺀다
const globals = readFileSync(
  new URL('../styles/globals.css', import.meta.url),
  'utf8',
);
const namesIn = (css: string, prefix: string) =>
  [
    ...css.matchAll(new RegExp(`--${prefix}-([a-z0-9]+(?:-[a-z0-9]+)*):`, 'g')),
  ].map(([, name]) => name);
const themeNames = (prefix: string) => namesIn(globals, prefix);

describe('cn: 디자인 토큰 클래스', () => {
  it.each(themeNames('font'))(
    'font-%s는 글꼴 계열이며 굵기와 별도로 합친다',
    (name) => {
      expect(cn('font-mono', `font-${name}`)).toBe(`font-${name}`);
      expect(cn('font-semibold', `font-${name}`)).toBe(
        `font-semibold font-${name}`,
      );
    },
  );

  it('토큰 이름은 하이픈이 든 이름까지 읽고, 보조 값은 뺀다', () => {
    const css = `
      --text-label: 14px;
      --text-label--line-height: 1.45;
      --text-body-strong: 16px;
    `;

    expect(namesIn(css, 'text')).toEqual(['label', 'body-strong']);
  });

  it.each(themeNames('text'))(
    'text-%s는 글자 크기라서 글자 색과 함께 남고, 다른 크기와는 합쳐진다',
    (name) => {
      expect(cn(`text-${name}`, 'text-foreground')).toBe(
        `text-${name} text-foreground`,
      );
      expect(cn('text-xs', `text-${name}`)).toBe(`text-${name}`);
    },
  );

  it.each(themeNames('radius'))(
    'rounded-%s는 다른 모서리와 합쳐진다',
    (name) => {
      expect(cn('rounded-none', `rounded-${name}`)).toBe(`rounded-${name}`);
    },
  );

  it.each(themeNames('shadow'))(
    'shadow-%s는 다른 그림자와 합쳐진다',
    (name) => {
      expect(cn('shadow-none', `shadow-${name}`)).toBe(`shadow-${name}`);
    },
  );

  it.each(themeNames('container'))(
    'max-w-%s는 다른 최대 폭과 합쳐진다',
    (name) => {
      expect(cn('max-w-none', `max-w-${name}`)).toBe(`max-w-${name}`);
    },
  );
});
