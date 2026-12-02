/** 고객이 청구 금액을 입금할 계좌. MVP는 운영자가 입금을 직접 확인한다(정의서 8.4) */
export type DepositAccount = {
  bank: string;
  accountNumber: string;
  holder: string;
};

/**
 * 기업 계좌를 받기 전까지 쓰는 시연용 계좌 (5차 QA, 팀이 정한 더미 통장).
 * Docker 이미지 빌드에 NEXT_PUBLIC_DEPOSIT_* 빌드 인자가 아직 없어 배포본은 이 값을 쓴다.
 * 기업 계좌를 받으면 배포 환경의 NEXT_PUBLIC_DEPOSIT_* 값으로 넣는다 (docs/screens.md 4장 '고객 결제 방법')
 */
export const TEMPORARY_DEPOSIT_ACCOUNT: DepositAccount = {
  bank: '지역농축협',
  accountNumber: '123-4567-8901-23',
  holder: '김싸피',
};

export type DepositAccountEnv = {
  bank?: string;
  accountNumber?: string;
  holder?: string;
};

// Next는 빌드할 때 `process.env.NEXT_PUBLIC_…`를 글자 그대로 찾아 값으로 바꿔 넣는다.
// 구조 분해나 변수 키로 읽으면 브라우저 코드에서 비므로 하나씩 적는다
const BUILT_ENV: DepositAccountEnv = {
  bank: process.env.NEXT_PUBLIC_DEPOSIT_BANK,
  accountNumber: process.env.NEXT_PUBLIC_DEPOSIT_ACCOUNT,
  holder: process.env.NEXT_PUBLIC_DEPOSIT_HOLDER,
};

/**
 * 입금 계좌를 읽는 곳은 여기 하나다(05-3 결제 안내, 07 결제 카드도 이 함수를 쓴다). 화면 코드에 계좌를 적지 않는다.
 * 셋 다 있을 때만 설정값을 쓰고, 하나라도 비면 셋 다 임시 계좌로 둔다(실제 은행 이름에 0 계좌가 섞여 보이지 않게).
 * 값은 빌드할 때 박히므로 바꾸면 다시 빌드한다. BE가 입금 계좌를 내려 주면 그 값을 먼저 쓴다
 */
export function depositAccount(
  env: DepositAccountEnv = BUILT_ENV,
): DepositAccount {
  const bank = env.bank?.trim();
  const accountNumber = env.accountNumber?.trim();
  const holder = env.holder?.trim();
  if (!bank || !accountNumber || !holder) return TEMPORARY_DEPOSIT_ACCOUNT;
  return { bank, accountNumber, holder };
}

/** '복사'로 넣는 글. 은행 앱은 붙여 넣은 '은행 계좌번호'에서 은행과 번호를 함께 알아본다 */
export function depositAccountText({ bank, accountNumber }: DepositAccount) {
  return `${bank} ${accountNumber}`;
}
