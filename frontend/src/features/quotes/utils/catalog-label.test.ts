import { describe, expect, it } from 'vitest';
import { finishLabels } from './catalog-label';

describe('후처리 이름 대체 문구', () => {
  it('아는 이름은 그대로, 못 찾은 것은 끝에 한 번만 모아 적는다', () => {
    expect(finishLabels(['샌딩', '도색'])).toEqual(['샌딩', '도색']);
    expect(finishLabels([undefined, '샌딩'])).toEqual([
      '샌딩',
      '선택한 후처리',
    ]);
    expect(finishLabels([undefined, undefined])).toEqual(['선택한 후처리 2개']);
    expect(finishLabels([undefined], '추천 후처리')).toEqual(['추천 후처리']);
    expect(finishLabels([])).toEqual([]);
  });
});
