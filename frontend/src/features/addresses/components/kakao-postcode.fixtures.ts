// 주소 찾기 시험이 같이 쓰는 카카오 우편번호 대역 (배송지 관리 · 주문 확정)
import type { KakaoPostcodeData } from '@/lib/kakao-postcode';

/**
 * 카카오 검색 화면 대신 고르면 바로 끝나는 버튼을 그린다.
 * `vi.mock('@/lib/kakao-postcode', …)`에서 원래 모듈 위에 덮어 쓴다
 */
export const kakaoPostcodeStub = {
  loadKakaoPostcode: () => Promise.resolve(),
  embedKakaoPostcode: (
    element: HTMLElement,
    options: { oncomplete: (data: KakaoPostcodeData) => void },
  ) => {
    const pick = document.createElement('button');
    pick.type = 'button';
    pick.textContent = '06220 테헤란로 212';
    pick.onclick = () =>
      options.oncomplete({
        zonecode: '06220',
        userSelectedType: 'R',
        roadAddress: '서울 강남구 테헤란로 212',
        jibunAddress: '서울 강남구 역삼동 718-5',
        autoJibunAddress: '',
        bname: '역삼동',
        buildingName: '',
        apartment: 'N',
      });
    element.append(pick);
  },
};
