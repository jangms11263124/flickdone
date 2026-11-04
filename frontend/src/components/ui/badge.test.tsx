import { Sparkles } from 'lucide-react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Badge, type BadgeTone } from './badge';
import { attrsOf } from './test-markup';

describe('Badge', () => {
  it.each<[BadgeTone, string]>([
    ['success', 'lucide-check'],
    ['warning', 'lucide-triangle-alert'],
    ['danger', 'lucide-x'],
  ])('%s는 색만으로 구분하지 않게 아이콘을 붙인다', (tone, icon) => {
    const html = renderToStaticMarkup(<Badge tone={tone}>문구</Badge>);

    expect(attrsOf(html, 'span')('data-tone')).toBe(tone);
    expect(attrsOf(html, 'svg')('class')).toContain(icon);
    expect(attrsOf(html, 'svg')('aria-hidden')).toBe('true');
    expect(html).toContain('문구');
  });

  it.each<BadgeTone>(['neutral', 'info', 'lavender', 'plain', 'muted'])(
    '%s는 기본으로 아이콘이 없다',
    (tone) => {
      expect(
        renderToStaticMarkup(<Badge tone={tone}>문구</Badge>),
      ).not.toContain('<svg');
    },
  );

  it('icon으로 아이콘을 바꾸거나 null로 뺄 수 있다', () => {
    const custom = renderToStaticMarkup(
      <Badge tone="lavender" icon={Sparkles}>
        AI 제안
      </Badge>,
    );
    const hidden = renderToStaticMarkup(
      <Badge tone="success" icon={null}>
        결제 확인
      </Badge>,
    );

    expect(attrsOf(custom, 'svg')('class')).toContain('lucide-sparkles');
    expect(hidden).not.toContain('<svg');
  });

  it('plain · muted는 배경 없이 글자만 (고객 화면 상태)', () => {
    for (const tone of ['plain', 'muted'] as const) {
      const html = renderToStaticMarkup(<Badge tone={tone}>제작 중</Badge>);
      const cls = attrsOf(html, 'span')('class') ?? '';
      expect(cls).toContain('bg-transparent');
      expect(cls).not.toContain('bg-secondary');
    }
  });
});
