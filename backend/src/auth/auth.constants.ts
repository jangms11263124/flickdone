/** 인증 기본값 (docs/erd.md 5장, docs/api.md 2장). 설계서에 수치가 없던 값은 2026-10-20 팀 결정 */

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const REFRESH_TOKEN_TTL_SECONDS = 14 * 24 * 60 * 60; // 로그인 유지(rememberMe)
export const SESSION_REFRESH_TTL_SECONDS = 24 * 60 * 60; // 로그인 유지 안 함: 세션 쿠키 + 서버 만료 1일 (S15P31D110-288)
export const REFRESH_GRACE_SECONDS = 30; // 이미 쓴 토큰을 탭 동시 갱신으로 봐주는 시간 (토큰당 1번)
export const TRUSTED_DEVICE_TTL_SECONDS = 90 * 24 * 60 * 60;

export const REFRESH_COOKIE = 'refresh_token';
export const REFRESH_COOKIE_PATH = '/api/v1/auth';
export const TRUSTED_DEVICE_COOKIE_PREFIX = 'trusted_device_'; // + 이메일 해시 앞 16자 (계정마다 따로)

/** 로그인 실패 제한 (ERD 5.5). 창 안에서 한도를 넘으면 거부 시간을 30초부터 두 배씩, 최대 5분 */
export const LOGIN_WINDOW_SECONDS = 15 * 60;
export const LOGIN_LIMITS = {
  IP: 30,
  EMAIL_IP: 5,
  EMAIL: 10, // 신뢰 기기는 이 단위로 막지 않음
  DEVICE: 10,
} as const;
export const LOGIN_DELAY_FIRST_SECONDS = 30;
export const LOGIN_DELAY_MAX_SECONDS = 5 * 60;

/** 가입 호출 제한 (ERD 5.6): IP당 1시간 10회 */
export const SIGNUP_LIMIT = { count: 10, windowSeconds: 60 * 60 };
/** 초대 수락도 가입과 같게 IP당 1시간 10회 (ERD 5.6) */
export const ACCEPT_INVITE_LIMIT = SIGNUP_LIMIT;

/** 초대 링크 유효기간 (설계서에 수치 없음, 2026-10-23 팀 결정) */
export const INVITE_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;

/** 비밀번호 재설정: 메일은 이메일당 1시간 3번 (ERD 5.3). 링크 1시간·IP 한도(가입과 같게)는 설계서에 수치 없음, 2026-11-02 결정 */
export const PASSWORD_RESET_MAILS_PER_HOUR = 3;
export const PASSWORD_RESET_TOKEN_TTL_SECONDS = 60 * 60;
export const PASSWORD_RESET_LIMIT = SIGNUP_LIMIT;

/** 탈퇴 계정의 익명 이메일 도메인 (`deleted+{publicId}@…`, ERD 5.11). 가입·초대에 못 쓰게 막아 탈퇴가 이메일 충돌로 실패하지 않는다 */
export const WITHDRAWN_EMAIL_DOMAIN = 'withdrawn.invalid';

/**
 * 가입 때 기록하는 현재 약관 버전 (ERD 5.13). 약관 본문은 기업에서 아직 받지 못해 임시 버전이다.
 * 본문을 받으면 그 시행일로 바꾸고, 약관이 바뀔 때마다 올린다. 버전은 요청으로 받지 않고 서버가 정한다
 */
export const CONSENT_VERSIONS = {
  TERMS_OF_SERVICE: '2026-11-draft',
  PRIVACY_POLICY: '2026-11-draft',
} as const;

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;
