import { describe, expect, it } from 'vitest';
import { customerCatalogName, finishLabels } from './catalog-label';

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

describe('고객 화면 재질 · 후처리 이름', () => {
  it('영어만 든 괄호는 빼고, 한글이 섞인 괄호와 영어뿐인 이름은 그대로 둔다', () => {
    expect(customerCatalogName('고강도(Tough)')).toBe('고강도');
    expect(customerCatalogName('연질(Flexible 80A)')).toBe('연질');
    expect(customerCatalogName('내마모·연성 (Durable)')).toBe('내마모·연성');
    expect(customerCatalogName('투명 코팅(UV 차단)')).toBe(
      '투명 코팅(UV 차단)',
    );
    expect(customerCatalogName('기본 후처리(세척·건조·경화)')).toBe(
      '기본 후처리(세척·건조·경화)',
    );
    expect(customerCatalogName('Flexible 80A')).toBe('Flexible 80A');
    expect(customerCatalogName('(Tough)')).toBe('(Tough)');
  });
});
