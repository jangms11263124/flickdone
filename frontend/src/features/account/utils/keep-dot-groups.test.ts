import { describe, expect, it } from 'vitest';
import { keepDotGroups } from './keep-dot-groups';

describe('keepDotGroups', () => {
  it('가운뎃점 앞뒤 공백을 줄바꿈 없는 공백으로 바꾼다', () => {
    expect(keepDotGroups('이름 · 연락처, 견적 · 파일')).toBe(
      '이름 · 연락처, 견적 · 파일',
    );
  });

  it('가운뎃점이 없으면 그대로 둔다', () => {
    expect(keepDotGroups('주문 기록')).toBe('주문 기록');
  });
});
