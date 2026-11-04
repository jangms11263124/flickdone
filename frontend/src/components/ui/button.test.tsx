import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Button, buttonVariants } from './button';
import { attrsOf } from './test-markup';

describe('Button', () => {
  it('기본은 secondary이고 폼을 실수로 제출하지 않도록 type="button"', () => {
    const button = attrsOf(
      renderToStaticMarkup(<Button>돌아가기</Button>),
      'button',
    );

    expect(button('type')).toBe('button');
    expect(button('data-variant')).toBe('secondary');
  });

  it('처리 중이면 누를 수 없고 aria-busy와 처리 중 문구를 보여 준다', () => {
    const html = renderToStaticMarkup(
      <Button type="submit" variant="primary" loading loadingText="로그인 중">
        로그인
      </Button>,
    );
    const button = attrsOf(html, 'button');

    expect(button('type')).toBe('submit');
    expect(button('disabled')).toBe('');
    expect(button('aria-busy')).toBe('true');
    expect(html).toContain('로그인 중');
    expect(html).not.toContain('>로그인<');
    expect(attrsOf(html, 'svg')('aria-hidden')).toBe('true');
  });

  it('처리 중 문구가 없으면 원래 문구를 그대로 둔다', () => {
    const html = renderToStaticMarkup(<Button loading>저장</Button>);

    expect(html).toContain('저장');
    expect(attrsOf(html, 'button')('aria-busy')).toBe('true');
  });

  it('처리 중이 아니면 aria-busy를 붙이지 않는다', () => {
    const button = attrsOf(
      renderToStaticMarkup(<Button>저장</Button>),
      'button',
    );

    expect(button('aria-busy')).toBeUndefined();
    expect(button('disabled')).toBeUndefined();
  });

  it.each(['icon', 'icon-sm'] as const)(
    '아이콘 버튼(%s)은 처리 중에 아이콘 대신 진행 표시만 둔다 (이름은 aria-label)',
    (size) => {
      const html = renderToStaticMarkup(
        <Button size={size} aria-label="새로고침" loading>
          <svg data-testid="refresh" />
        </Button>,
      );

      expect(attrsOf(html, 'button')('aria-label')).toBe('새로고침');
      expect(html).not.toContain('data-testid="refresh"');
    },
  );

  it('작은 아이콘 버튼은 32px로 보이지만 누르는 영역은 사방으로 넓혀 44px를 지킨다', () => {
    const classes =
      attrsOf(
        renderToStaticMarkup(
          <Button variant="quiet" size="icon-sm" aria-label="빼기">
            <svg />
          </Button>,
        ),
        'button',
      )('class')?.split(' ') ?? [];

    expect(classes).toEqual(
      expect.arrayContaining([
        'size-8',
        'relative',
        'after:absolute',
        'after:-inset-1.75',
      ]),
    );
    expect(classes).not.toContain('size-11');
  });

  it('soft는 테두리 없이 옅은 파란 바탕이다', () => {
    const button = attrsOf(
      renderToStaticMarkup(<Button variant="soft">다시 시도</Button>),
      'button',
    );
    const classes = button('class')?.split(' ') ?? [];

    expect(button('data-variant')).toBe('soft');
    expect(classes).toEqual(
      expect.arrayContaining([
        'border-transparent',
        'bg-accent',
        'text-accent-foreground',
      ]),
    );
  });

  it('작은 버튼은 36px로 보이지만 누르는 영역은 위아래로 넓혀 44px를 지킨다', () => {
    const button = attrsOf(
      renderToStaticMarkup(<Button size="sm">다시 시도</Button>),
      'button',
    );
    const classes = button('class')?.split(' ') ?? [];

    expect(button('data-size')).toBe('sm');
    expect(classes).toEqual(
      expect.arrayContaining([
        'rounded-button',
        'min-h-9',
        'relative',
        'after:absolute',
        'after:-inset-y-1.25',
      ]),
    );
    expect(classes).not.toContain('min-h-12');
  });

  it('꺼진 primary는 회색으로 채우고, 다른 버튼은 제 모양을 둔 채 흐리게 한다', () => {
    expect(buttonVariants({ variant: 'primary' })).toContain(
      'disabled:bg-disabled',
    );
    for (const variant of ['secondary', 'quiet', 'danger', 'soft'] as const) {
      const className = buttonVariants({ variant });
      expect(className).toContain('disabled:opacity-60');
      expect(className).not.toContain('disabled:bg-disabled');
    }
  });

  it('꺼진 soft는 옅은 파란 바탕을 둔 채 흐려지고, 마우스를 올려도 바탕이 바뀌지 않는다', () => {
    const button = attrsOf(
      renderToStaticMarkup(
        <Button variant="soft" size="sm" disabled>
          다시 시도
        </Button>,
      ),
      'button',
    );
    const classes = button('class')?.split(' ') ?? [];

    expect(button('disabled')).toBe('');
    expect(classes).toEqual(
      expect.arrayContaining([
        'bg-accent',
        'disabled:opacity-60',
        'disabled:hover:bg-accent',
      ]),
    );
    expect(classes).not.toContain('disabled:bg-disabled');
  });

  it('링크를 버튼 모양으로 쓸 때는 buttonVariants 클래스를 붙인다', () => {
    const className = buttonVariants({ variant: 'primary' });

    expect(className).toContain('rounded-button');
    expect(className).toContain('bg-primary');
  });
});
