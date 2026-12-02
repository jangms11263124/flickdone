import { describe, expect, it } from 'vitest';
import { postcodeAddress, type KakaoPostcodeData } from './kakao-postcode';

const data: KakaoPostcodeData = {
  zonecode: '06220',
  userSelectedType: 'R',
  roadAddress: '서울 강남구 테헤란로 212',
  jibunAddress: '서울 강남구 역삼동 718-5',
  autoJibunAddress: '',
  bname: '역삼동',
  buildingName: '멀티캠퍼스',
  apartment: 'N',
};

describe('postcodeAddress', () => {
  it('도로명은 법정동 · 건물 이름을 괄호로 붙인다', () => {
    expect(postcodeAddress(data)).toBe(
      '서울 강남구 테헤란로 212 (역삼동, 멀티캠퍼스)',
    );
    expect(postcodeAddress({ ...data, buildingName: '' })).toBe(
      '서울 강남구 테헤란로 212 (역삼동)',
    );
  });

  it('법정리(…리)는 붙이지 않는다', () => {
    expect(
      postcodeAddress({
        ...data,
        bname: '봉강리',
        buildingName: '',
        roadAddress: '경북 칠곡군 왜관읍 중앙로 1',
      }),
    ).toBe('경북 칠곡군 왜관읍 중앙로 1');
  });

  it('지번을 고르면 지번 주소, 비어 있으면 자동 지번', () => {
    expect(postcodeAddress({ ...data, userSelectedType: 'J' })).toBe(
      '서울 강남구 역삼동 718-5',
    );
    expect(
      postcodeAddress({
        ...data,
        userSelectedType: 'J',
        jibunAddress: '',
        autoJibunAddress: '서울 강남구 역삼동 718',
      }),
    ).toBe('서울 강남구 역삼동 718');
  });
});
