/**
 * 카카오 우편번호 서비스 (https://postcode.map.kakao.com/guide). 키 · 사용료 없이 상업 서비스에도 쓸 수 있다.
 * 스크립트는 주소 찾기를 처음 열 때만 받는다. 검색 화면은 postcode.map.kakao.com iframe으로 그려진다.
 * 보안 헤더(CSP, lib/csp.ts)가 이 두 출처를 연다. 주소를 바꾸면 CSP도 함께 바뀐다 (docs/screens.md 5장 92번)
 */
export const KAKAO_POSTCODE_SCRIPT =
  'https://t1.kakaocdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js';

/** 검색 화면 iframe 출처 */
export const KAKAO_POSTCODE_FRAME_ORIGIN = 'https://postcode.map.kakao.com';

/** 고른 주소 중 화면이 쓰는 값 (가이드 oncomplete data) */
export type KakaoPostcodeData = {
  /** 우편번호 5자리 */
  zonecode: string;
  /** 고객이 고른 주소 종류 R(도로명) · J(지번) */
  userSelectedType: 'R' | 'J';
  roadAddress: string;
  jibunAddress: string;
  /** 지번을 '선택 안 함'으로 고르면 비고 이 값에 들어온다 */
  autoJibunAddress: string;
  /** 법정동 · 법정리 이름 */
  bname: string;
  buildingName: string;
  /** 공동주택이면 'Y' */
  apartment: 'Y' | 'N';
};

/** 검색 화면 색. 가이드의 테마 마법사 이름 그대로 (#RRGGBB) */
export type KakaoPostcodeTheme = Partial<
  Record<
    | 'bgColor'
    | 'searchBgColor'
    | 'contentBgColor'
    | 'pageBgColor'
    | 'textColor'
    | 'queryTextColor'
    | 'postcodeTextColor'
    | 'emphTextColor'
    | 'outlineColor',
    string
  >
>;

type KakaoPostcodeOptions = {
  oncomplete: (data: KakaoPostcodeData) => void;
  width?: string;
  height?: string;
  theme?: KakaoPostcodeTheme;
  /** 고른 뒤 검색 화면을 지운다 */
  autoClose?: boolean;
  /** 지번 주소를 고를 때 도로명 주소도 함께 보인다 */
  autoMappingRoad?: boolean;
  /** 화면 아래 '우편번호 서비스 안내' 등 */
  hideMapBtn?: boolean;
  hideEngBtn?: boolean;
};

type KakaoPostcode = {
  embed: (
    element: HTMLElement,
    options?: { q?: string; autoClose?: boolean },
  ) => void;
};

declare global {
  interface Window {
    kakao?: {
      Postcode?: new (options: KakaoPostcodeOptions) => KakaoPostcode;
    };
  }
}

let loading: Promise<void> | null = null;

/** 스크립트를 한 번만 받는다. 실패하면 다음에 다시 받는다 */
export function loadKakaoPostcode(): Promise<void> {
  if (globalThis.window?.kakao?.Postcode) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = KAKAO_POSTCODE_SCRIPT;
    script.async = true;
    script.onload = () => {
      if (globalThis.window.kakao?.Postcode) resolve();
      else reject(new Error('kakao postcode unavailable'));
    };
    script.onerror = () => reject(new Error('kakao postcode script failed'));
    document.head.append(script);
  }).catch((error: unknown) => {
    loading = null;
    document
      .querySelectorAll(`script[src="${KAKAO_POSTCODE_SCRIPT}"]`)
      .forEach((script) => script.remove());
    throw error;
  });
  return loading;
}

/** 검색 화면을 element 안에 그린다. 스크립트가 받아져 있어야 한다 */
export function embedKakaoPostcode(
  element: HTMLElement,
  options: KakaoPostcodeOptions,
): void {
  const Postcode = globalThis.window?.kakao?.Postcode;
  if (!Postcode) throw new Error('kakao postcode not loaded');
  new Postcode({ width: '100%', height: '100%', ...options }).embed(element);
}

/**
 * 고른 주소를 기본 주소 한 줄로. 도로명이면 법정동 · 건물 이름을 괄호로 붙인다
 * (예: '서울 강남구 테헤란로 212 (역삼동, 멀티캠퍼스)'). 가이드 예시는 공동주택만 건물 이름을 붙이지만,
 * 택배 기사가 건물을 찾기 쉽게 검색 목록에 보인 이름을 모두 붙인다
 */
export function postcodeAddress(data: KakaoPostcodeData): string {
  if (data.userSelectedType === 'J') {
    return data.jibunAddress || data.autoJibunAddress;
  }
  const extras: string[] = [];
  // 법정동은 '동 · 로 · 가'로 끝날 때만 붙인다 (법정리는 빼기)
  if (data.bname && /[동로가]$/.test(data.bname)) extras.push(data.bname);
  if (data.buildingName) extras.push(data.buildingName);
  return extras.length > 0
    ? `${data.roadAddress} (${extras.join(', ')})`
    : data.roadAddress;
}
