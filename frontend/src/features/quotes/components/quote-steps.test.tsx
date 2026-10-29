import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { QuoteSteps } from './quote-steps';

describe('QuoteSteps', () => {
  it('현재 단계에만 aria-current="step", 지난 단계는 체크로 색 말고도 구분한다', () => {
    const html = renderToStaticMarkup(<QuoteSteps current="review" />);
    const items = html.match(/<li\b[^>]*>/g) ?? [];

    expect(items).toHaveLength(4);
    expect(items.map((li) => /data-state="(\w+)"/.exec(li)?.[1])).toEqual([
      'done',
      'done',
      'current',
      'upcoming',
    ]);
    expect(items.filter((li) => li.includes('aria-current="step"'))).toEqual([
      items[2],
    ]);
    expect(html.match(/lucide-check/g)).toHaveLength(2);
  });

  it('화면 읽기 프로그램에 지난 · 현재 · 남은 단계를 글자로 알린다', () => {
    const html = renderToStaticMarkup(<QuoteSteps current="conditions" />);

    expect(html).toContain('파일 올리기</span><span class="sr-only">완료');
    expect(html).toContain('제작 조건</span><span class="sr-only">현재 단계');
    expect(html).toContain('견적 확인</span><span class="sr-only">남은 단계');
  });
});
