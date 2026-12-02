import { describe, expect, it } from 'vitest';
import { MAX_INTERPRET_TEXT } from './interpret';
import { addExample } from './start-request';

describe('addExample', () => {
  it('입력창이 비어 있으면 예시만 채운다', () => {
    expect(addExample('', '흰색으로 5개')).toBe('흰색으로 5개');
    expect(addExample('  \n', '흰색으로 5개')).toBe('흰색으로 5개');
  });

  it('쓰던 글은 지우지 않고 뒤에 쉼표로 잇는다', () => {
    expect(addExample('표면은 매끈하게', '흰색으로 5개')).toBe(
      '표면은 매끈하게, 흰색으로 5개',
    );
    expect(addExample('표면은 매끈하게. ', '흰색으로 5개')).toBe(
      '표면은 매끈하게. 흰색으로 5개',
    );
  });

  it('같은 예시가 이미 있거나 한도를 넘기면 그대로 둔다', () => {
    expect(addExample('흰색으로 5개, 금요일까지', '흰색으로 5개')).toBe(
      '흰색으로 5개, 금요일까지',
    );
    const full = 'a'.repeat(MAX_INTERPRET_TEXT);
    expect(addExample(full, '흰색으로 5개')).toBe(full);
  });
});
