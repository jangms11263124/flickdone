import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Field, controlClassName } from './field';
import { Input } from './input';
import { NativeSelect, NativeSelectOption } from './native-select';
import { Textarea } from './textarea';
import { attrsOf } from './test-markup';

describe('Field', () => {
  it('바로 저장되는 칸(announceError)만 오류를 바로 읽고, 보통 칸은 입력에 이어 읽는다', () => {
    const live = attrsOf(
      renderToStaticMarkup(
        <Field label="수량" error="1 ~ 10,000개로 적어주세요" announceError>
          <Input />
        </Field>,
      ),
      'p',
    );
    const plain = attrsOf(
      renderToStaticMarkup(
        <Field label="이메일" error="이메일을 입력해주세요">
          <Input />
        </Field>,
      ),
      'p',
    );

    expect(live('role')).toBe('alert');
    expect(plain('role')).toBeUndefined();
  });

  it('label·설명·오류를 입력에 연결하고, 오류가 있으면 aria-invalid를 붙인다', () => {
    const html = renderToStaticMarkup(
      <Field
        label="이메일"
        description="가입할 때 쓴 이메일"
        error="이메일 형식이 아닙니다"
      >
        <Input name="email" type="email" />
      </Field>,
    );
    const input = attrsOf(html, 'input');
    const id = input('id');

    expect(id).toBeTruthy();
    expect(attrsOf(html, 'label')('for')).toBe(id);
    expect(input('aria-describedby')).toBe(`${id}-description ${id}-error`);
    expect(input('aria-invalid')).toBe('true');
    expect(html).toContain(`<p id="${id}-description"`);
    // 여러 칸이 한꺼번에 틀려도 경고가 연달아 읽히지 않도록 role="alert"는 쓰지 않는다
    expect(html).toContain(`<p id="${id}-error"`);
    expect(html).not.toContain('role="alert"');
    // 색만으로 알리지 않도록 오류 앞에 아이콘(읽지 않음)을 둔다
    expect(html).toMatch(
      /<p id="[^"]+-error"[^>]*><svg[^>]*aria-hidden="true"[^>]*>.*<\/svg><span>이메일 형식이 아닙니다<\/span><\/p>/,
    );
  });

  it('설명·오류가 없으면 aria-describedby·aria-invalid를 붙이지 않는다', () => {
    const html = renderToStaticMarkup(
      <Field label="이름">
        <Input name="name" />
      </Field>,
    );
    const input = attrsOf(html, 'input');

    expect(input('aria-describedby')).toBeUndefined();
    expect(input('aria-invalid')).toBeUndefined();
  });

  it('입력에 직접 준 id를 label에도 쓰고, 입력에 준 aria-describedby도 이어 붙인다', () => {
    const html = renderToStaticMarkup(
      <Field label="비밀번호" description="8~128자">
        <Input
          id="signup-password"
          type="password"
          aria-describedby="caps-lock-notice"
        />
      </Field>,
    );
    const input = attrsOf(html, 'input');

    expect(input('id')).toBe('signup-password');
    expect(attrsOf(html, 'label')('for')).toBe('signup-password');
    expect(input('aria-describedby')).toBe(
      'signup-password-description caps-lock-notice',
    );
  });

  it.each([
    ['textarea', <Textarea key="textarea" name="reason" />],
    [
      'select',
      <NativeSelect key="select" name="status">
        <NativeSelectOption value="OPEN">대기</NativeSelectOption>
      </NativeSelect>,
    ],
  ])('%s도 같은 방식으로 연결된다', (tag, control) => {
    const html = renderToStaticMarkup(
      <Field label="항목" error="필수 항목입니다">
        {control}
      </Field>,
    );
    const element = attrsOf(html, tag);
    const id = element('id');

    expect(attrsOf(html, 'label')('for')).toBe(id);
    expect(element('aria-describedby')).toBe(`${id}-error`);
    expect(element('aria-invalid')).toBe('true');
  });

  it('Field 밖의 입력은 받은 속성을 그대로 쓴다', () => {
    const html = renderToStaticMarkup(
      <Input id="search" aria-label="주문번호 검색" readOnly />,
    );
    const input = attrsOf(html, 'input');

    expect(input('id')).toBe('search');
    expect(input('aria-label')).toBe('주문번호 검색');
    expect(input('aria-describedby')).toBeUndefined();
    expect(input('aria-invalid')).toBeUndefined();
  });

  it('포커스 선은 칸 바깥에 띄우지 않고 테두리 자리를 2px 파랑으로, 오류 칸은 빨강 그대로 (S15P31D110-380)', () => {
    const classes = controlClassName.split(' ');
    expect(classes).toEqual(
      expect.arrayContaining([
        // outline-none은 고대비 모드에서 포커스 표시를 다 지운다. hidden은 투명 선이라 그 모드에서 보인다
        'focus-visible:outline-hidden',
        'focus-visible:border-ring',
        'focus-visible:inset-ring',
        'focus-visible:inset-ring-ring',
        'aria-invalid:focus-visible:border-danger',
        'aria-invalid:focus-visible:inset-ring-danger',
      ]),
    );
    expect(controlClassName).not.toContain('outline-danger');
    expect(classes).not.toContain('focus-visible:outline-none');
  });

  it('오류 칸은 포커스하면 평소 오류 칸과 다르게 안쪽 선을 굵힌다(커서 없는 Select · 날짜 단추도 보이게, WCAG 2.4.7)', () => {
    const classes = controlClassName.split(' ');
    const rest = classes
      .filter(
        (name) =>
          name.startsWith('aria-invalid:') &&
          !name.startsWith('aria-invalid:focus-visible:'),
      )
      .map((name) => name.replace('aria-invalid:', ''));
    const focused = classes
      .filter((name) => name.startsWith('aria-invalid:focus-visible:'))
      .map((name) => name.replace('aria-invalid:focus-visible:', ''));
    expect(focused).toContain('inset-ring-2');
    expect(rest).not.toContain('inset-ring-2');
    // 포커스 때 더하는 것이 평소 오류 칸에 이미 있는 것만이면 모양이 같아진다
    expect(focused.some((name) => !rest.includes(name))).toBe(true);
  });
});
