import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Money, Quantity } from './amount';
import { attrsOf } from './test-markup';

describe('Money · Quantity', () => {
  it('금액을 84,000원으로 보이고 숫자 폭을 고정한다', () => {
    const html = renderToStaticMarkup(
      <Money amount={84000} className="font-bold" />,
    );

    expect(html).toContain('84,000원');
    expect(attrsOf(html, 'span')('class')).toContain('tabular-nums');
    expect(attrsOf(html, 'span')('class')).toContain('font-bold');
  });

  it('수량도 tabular-nums', () => {
    const html = renderToStaticMarkup(<Quantity value={1200} />);

    expect(html).toContain('1,200개');
    expect(attrsOf(html, 'span')('class')).toContain('tabular-nums');
  });
});
