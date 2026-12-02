import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { Sentences } from '@/components/ui/sentences';
import { cn } from '@/lib/utils';

// 근거: 정의서 F3-01 · F3-08, docs/api.md `POST /auth/signup`, docs/erd.md `users`.
// 보유 기간은 문서에 없어 "회원 탈퇴 시까지"로 두고 기업에 확인한다 (docs/screens.md 4장).
// 탈퇴해도 주문 기록은 남으므로(ERD 5.11) 법령에 따른 보관을 예외로 함께 적는다.
// 법에서 정한 고지라 다른 화면과 달리 해요체가 아닌 문어체(합니다)로 쓴다
export type PrivacyItem = { term: string; detail: string };

/** 01-2 가입의 개인정보 수집 · 이용 */
const SIGNUP_ITEMS: readonly PrivacyItem[] = [
  { term: '수집 항목', detail: '필수: 이메일, 비밀번호, 이름, 연락처' },
  {
    term: '이용 목적',
    detail:
      '회원가입 · 로그인 및 본인 확인, 견적 · 주문 처리 및 내역 관리, 주문 진행 안내 메일 발송 및 주문 관련 연락',
  },
  {
    term: '보유 기간',
    detail:
      '회원 탈퇴 시까지 보관합니다. 단, 관계 법령에 따라 보존해야 하는 주문 · 결제 기록은 해당 기간 동안 보관합니다.',
  },
  {
    term: '동의를 거부할 권리',
    detail:
      '동의를 거부할 수 있습니다. 단, 동의하지 않으면 회원가입을 할 수 없습니다.',
  },
];

/**
 * 개인정보 수집 · 이용 동의 줄. 체크박스(children) 오른쪽 "보기"를 누르면 아래에 요약을 펼친다.
 * "보기"는 체크박스 줄에 두고 내용은 줄 아래 전체 폭으로 펼치려고 summary만 줄 위에 띄운다.
 * items를 주지 않으면 01-2 가입 내용이다(05-3 배송 정보는 order-shipping의 내용을 준다).
 * '보기'는 글자만으로는 무엇을 보는지 몰라 화면 읽기 프로그램에 label로 고지 이름을 붙인다(고지마다 다르게 준다)
 */
export function PrivacyConsent({
  items = SIGNUP_ITEMS,
  label = '개인정보 수집 · 이용 내용 보기',
  scrollable = false,
  children,
}: Readonly<{
  items?: readonly PrivacyItem[];
  label?: string;
  /** 약관 전문처럼 긴 내용은 펼친 상자 높이를 묶고 안에서 스크롤한다(가입 버튼이 멀리 밀려나지 않게) */
  scrollable?: boolean;
  children: ReactNode;
}>) {
  return (
    <div className="relative">
      <div className="flex min-h-11 items-center pr-16">{children}</div>
      <details className="group">
        <summary
          aria-label={label}
          // 행동이라 14px(docs/ui-rules.md 6.1), 누르는 영역은 44px. 오른쪽 끝을 체크박스 줄 끝에 맞추고
          // 포커스 선이 글자를 둘러싸게 상자 안 여백을 고르게 둔다
          className="absolute top-0 -right-2 flex min-h-11 cursor-pointer list-none items-center gap-1 rounded-field px-2 text-label text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden"
        >
          보기
          <ChevronDown
            className="size-3.5 transition-transform group-open:rotate-180"
            aria-hidden="true"
          />
        </summary>
        <dl
          // 스크롤 상자는 키보드로도 내릴 수 있게 포커스를 받는다
          tabIndex={scrollable ? 0 : undefined} // NOSONAR: 넘치는 스크롤 상자는 키보드로 내려 볼 수 있게 포커스를 받아야 한다
          aria-label={scrollable ? label.replace(/ 보기$/, '') : undefined}
          className={cn(
            'mt-1 mb-2 grid gap-2.5 rounded-field bg-muted px-3 py-2.5 text-label',
            scrollable && 'max-h-64 overflow-y-auto overscroll-contain',
          )}
        >
          {items.map(({ term, detail }) => (
            <div key={term} className="grid gap-0.5">
              <dt className="font-semibold">{term}</dt>
              <dd className="text-muted-foreground">
                <Sentences text={detail} />
              </dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  );
}
