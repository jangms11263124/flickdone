import type { ReactNode } from 'react';
import { Sentences } from '@/components/ui/sentences';

type AuthMode = 'login' | 'signup';

/**
 * 소셜 버튼 모양 (카카오 가이드의 모서리 12px = 입력 칸 모서리 토큰, 높이 48px. docs/screens.md 5장 17번).
 * 소셜 버튼을 숨긴 동안 로그인 · 가입 제출 버튼은 다른 화면처럼 알약형이다. 소셜을 붙일 때 둘을 다시 맞춘다 (docs/ui-rules.md 2.4)
 */
export const AUTH_BUTTON_SHAPE = 'min-h-12 w-full rounded-field';

/** 큰 화면 왼쪽 서비스 소개 3단계 (견적 흐름 02 → 05 → 05-3) */
const STEPS = [
  { title: '파일 올리기', detail: 'STL · OBJ 파일을 올려요' },
  { title: '견적 확인', detail: '재질 · 수량을 고르면 금액이 나와요' },
  { title: '주문', detail: '견적서를 확인하고 주문해요' },
] as const;

const INTRO_LEAD: Record<AuthMode, string> = {
  login: '로그인하면 내 견적과 주문을 이어서 볼 수 있어요',
  signup: '가입하면 견적과 주문을 한곳에서 볼 수 있어요',
};

/**
 * 인증 화면(01 · 01-2 · 비밀번호 재설정)의 틀. 제목(id="auth-title")은 안에 둔다.
 * 휴대폰(sm 미만)은 테두리 · 배경 · 안쪽 여백을 빼 입력 칸이 화면 폭을 쓴다 (docs/ui-rules.md 7.3)
 */
export function AuthFrame({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <section
      aria-labelledby="auth-title"
      className="mx-auto grid w-full max-w-110 gap-5 sm:rounded-card sm:border sm:border-border sm:bg-card sm:p-6"
    >
      {children}
    </section>
  );
}

/**
 * 큰 화면(lg 이상) 카드 왼쪽의 서비스 소개. 처음 온 고객이 여기서 무엇을 하는지 알게 한다.
 * 폼보다 뒤에 읽히도록 DOM은 카드 뒤에 두고 화면에서만 왼쪽으로 옮긴다. 휴대폰은 폼만 둔다 (docs/ui-rules.md 3.14)
 */
function AuthIntro({ mode }: Readonly<{ mode: AuthMode }>) {
  return (
    <div className="hidden max-w-104 gap-7 lg:order-first lg:grid">
      <div className="grid gap-2.5">
        <p className="text-page font-bold text-balance">
          3D 프린팅 견적부터 주문까지 한곳에서
        </p>
        <p className="text-body text-muted-foreground">{INTRO_LEAD[mode]}</p>
      </div>
      <ol className="grid">
        {STEPS.map((step, index) => (
          <li
            key={step.title}
            className="grid grid-cols-[2rem_1fr] items-start gap-3.5 border-border py-3.5 not-first:border-t"
          >
            <span
              aria-hidden="true"
              className="grid size-8 place-items-center rounded-full bg-info-bg text-label font-bold text-info"
            >
              {index + 1}
            </span>
            <span className="grid gap-0.5">
              <span className="text-body font-semibold">{step.title}</span>
              <span className="text-label text-muted-foreground">
                {step.detail}
              </span>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/**
 * 로그인(01) · 회원가입(01-2) 공통 카드: 제목과, 큰 화면에서 왼쪽 서비스 소개.
 * 로그인 · 가입을 오가는 길은 카드 아래 문장 링크 하나로 둔다(탭 · 제목 · 아래 링크가 같은 일을 겹치지 않게, docs/ui-rules.md 3.14)
 */
export function AuthCard({
  mode,
  children,
}: Readonly<{ mode: AuthMode; children: ReactNode }>) {
  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,26rem)_27.5rem] lg:items-center lg:justify-center lg:gap-x-20 xl:gap-x-28">
      <AuthFrame>
        <h1 id="auth-title" className="text-section">
          {mode === 'login' ? '로그인' : '회원가입'}
        </h1>
        {children}
      </AuthFrame>
      <AuthIntro mode={mode} />
    </div>
  );
}

/**
 * 제출 버튼 위 실패 알림 (칸 하나에 붙일 수 없는 서버 오류). 문장마다 줄을 바꾼다.
 * 빨간 바탕과 문구가 이미 알리므로 경고 아이콘은 두지 않는다 (docs/ui-rules.md 5.2).
 * action은 다음에 할 일 링크(로그인 실패의 '비밀번호 찾기')로, 문장 아래 줄에 둔다
 */
export function FormAlert({
  children,
  action,
}: Readonly<{ children: string; action?: ReactNode }>) {
  return (
    <p
      role="alert"
      className="rounded-field bg-danger-bg p-3 text-label text-danger"
    >
      <Sentences text={children} />
      {action && <span className="mt-1 block">{action}</span>}
    </p>
  );
}
