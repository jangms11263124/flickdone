import { Fragment, type ReactNode } from 'react';
import { CircleCheck, Info } from 'lucide-react';
import { Sentences } from '@/components/ui/sentences';

type AuthMode = 'login' | 'signup';

/**
 * 소셜 버튼 모양 (카카오 가이드의 모서리 12px = 입력 칸 모서리 토큰, 높이 48px. docs/screens.md 5장 17번).
 * 소셜 버튼을 숨긴 동안 로그인 · 가입 제출 버튼은 다른 화면처럼 알약형이다. 소셜을 붙일 때 둘을 다시 맞춘다 (docs/ui-rules.md 2.4)
 */
export const AUTH_BUTTON_SHAPE = 'min-h-11 w-full rounded-field';

type IntroStep = { readonly title: string; readonly detail: string };
type IntroContent = {
  readonly title: string;
  readonly lead: string;
  readonly steps: readonly IntroStep[];
};

/** 서비스 이름 대신 하는 일을 말하는 한 줄. 큰 화면 소개의 큰 글이자 휴대폰 제목 아래 한 줄이다 */
const SERVICE_LINE = '3D 프린팅 견적부터 주문까지 한곳에서';

/** 로그인 · 가입 큰 화면 왼쪽 서비스 소개 3단계 (견적 흐름 02 → 05 → 05-3) */
const SERVICE_STEPS: readonly IntroStep[] = [
  { title: '파일 올리기', detail: 'STL · OBJ 파일을 올려요' },
  { title: '견적 확인', detail: '재질 · 수량을 고르면 금액이 나와요' },
  { title: '주문', detail: '견적서를 확인하고 주문해요' },
];

const SERVICE_INTRO: Record<AuthMode, IntroContent> = {
  login: {
    title: SERVICE_LINE,
    lead: '로그인하면 내 견적과 주문을 이어서 볼 수 있어요',
    steps: SERVICE_STEPS,
  },
  signup: {
    title: SERVICE_LINE,
    lead: '가입하면 견적과 주문을 한곳에서 볼 수 있어요',
    steps: SERVICE_STEPS,
  },
};

/** 비밀번호 재설정 큰 화면 왼쪽 안내. 메일 링크(1시간)로 바꾸는 순서를 미리 알린다 (docs/api.md 2장 POST /auth/password-reset) */
export const RESET_INTRO: IntroContent = {
  title: '메일로 새 비밀번호를 정해요',
  lead: '가입한 이메일만 있으면 돼요',
  steps: [
    { title: '이메일 넣기', detail: '가입한 이메일로 링크를 보내드려요' },
    { title: '메일 열기', detail: '1시간 안에 메일의 링크를 눌러요' },
    { title: '새 비밀번호 정하기', detail: '바꾼 비밀번호로 로그인해요' },
  ],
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
 * 큰 화면(lg 이상) 카드 왼쪽의 안내. 로그인 · 가입은 서비스 소개, 비밀번호 재설정은 바꾸는 순서를 보인다.
 * 폼보다 뒤에 읽히도록 DOM은 카드 뒤에 두고 화면에서만 왼쪽으로 옮긴다. 휴대폰 · 태블릿은 두지 않는다.
 * 위쪽 여백(카드 테두리 + 안쪽 여백 24px)으로 큰 글을 카드 제목 줄에 맞춘다 (docs/ui-rules.md 3.16)
 */
function AuthIntro({ content }: Readonly<{ content: IntroContent }>) {
  return (
    <div className="hidden max-w-104 gap-7 lg:order-first lg:grid lg:pt-6">
      <div className="grid gap-2.5">
        <p className="text-page font-bold text-balance">{content.title}</p>
        <p className="text-body text-muted-foreground">{content.lead}</p>
      </div>
      <ol className="grid">
        {content.steps.map((step, index) => (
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
 * 큰 화면 2단(왼쪽 안내 · 오른쪽 카드). 세 화면이 같은 자리에 카드를 두어 오갈 때 카드가 옆으로 튀지 않는다.
 * 위 맞춤이라 오류 · 펼친 고지로 카드가 길어져도 왼쪽 안내는 움직이지 않는다 (docs/ui-rules.md 3.16)
 */
export function AuthColumns({
  intro,
  children,
}: Readonly<{ intro: IntroContent; children: ReactNode }>) {
  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,26rem)_27.5rem] lg:items-start lg:justify-center lg:gap-x-20 xl:gap-x-28">
      {children}
      <AuthIntro content={intro} />
    </div>
  );
}

/**
 * 로그인(01) · 회원가입(01-2) 공통 카드: 제목과, 큰 화면에서 왼쪽 서비스 소개.
 * 휴대폰 · 태블릿은 왼쪽 소개 대신 제목 아래 한 줄로 무슨 서비스인지 알린다.
 * 로그인 · 가입을 오가는 길은 카드 아래 문장 링크 하나로 둔다(탭 · 제목 · 아래 링크가 같은 일을 겹치지 않게, docs/ui-rules.md 3.16)
 */
export function AuthCard({
  mode,
  children,
}: Readonly<{ mode: AuthMode; children: ReactNode }>) {
  return (
    <AuthColumns intro={SERVICE_INTRO[mode]}>
      <AuthFrame>
        <div className="grid gap-2">
          <h1 id="auth-title" className="text-section">
            {mode === 'login' ? '로그인' : '회원가입'}
          </h1>
          <p className="text-body text-muted-foreground lg:hidden">
            {SERVICE_LINE}
          </p>
        </div>
        {children}
      </AuthFrame>
    </AuthColumns>
  );
}

/**
 * 관리자 로그인(/backoffice/login) 카드. 운영자 · 관리자만 쓰는 화면이라 서비스 소개 없이 카드 하나만 가운데 둔다.
 * 제목 아래 한 줄로 어느 계정으로 로그인하는지 알린다.
 * 방금 끝낸 일의 안내(notice: 비밀번호를 바꿨어요 · 계정을 활성화했어요)가 있으면 그 한 줄 자리에 옅은 초록 바탕 · 초록 체크와 함께 둔다.
 * 둘 다 '로그인하세요'로 끝나 같은 말이 겹쳐서 기본 한 줄은 뺀다. 고객 로그인의 파란 상자(FormNotice)는 문장마다 줄을 바꿔
 * 짧은 두 줄 옆이 비어 보여, 여기서는 한 줄로 둔다
 */
export function BackofficeAuthCard({
  children,
  notice,
}: Readonly<{ children: ReactNode; notice?: string | null }>) {
  return (
    <AuthFrame>
      <div className="grid gap-2">
        <h1 id="auth-title" className="text-section">
          관리자 로그인
        </h1>
        {notice ? (
          // 옅은 초록 바탕은 입력 칸과 같은 폭으로 둔다. 글을 한 줄로 두어 바탕 오른쪽이 비지 않는다
          <p className="mt-1 flex items-start gap-2 rounded-field bg-success-bg px-3 py-2.5 text-label">
            <CircleCheck
              className="mt-0.5 size-4 shrink-0 text-success"
              aria-hidden="true"
            />
            {/* 넓으면 한 줄, 좁으면 문장 사이에서만 줄을 바꾼다(문장 중간에서 끊기지 않게) */}
            <span>
              {notice.split(/(?<=\.)\s+/).map((sentence) => (
                <Fragment key={sentence}>
                  <span className="inline-block">{sentence}</span>{' '}
                </Fragment>
              ))}
            </span>
          </p>
        ) : (
          <p className="text-body text-muted-foreground">
            관리자 계정으로 로그인하세요
          </p>
        )}
      </div>
      {children}
    </AuthFrame>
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

/**
 * 폼 위 파란 안내(왜 로그인하는지 · 비밀번호를 바꿨어요 등). 두 문장이면 문장마다 줄을 바꾼다 (docs/ui-rules.md 6.3).
 * 안내 앞 ⓘ는 둔다 (docs/ui-rules.md 5.2)
 */
export function FormNotice({ children }: Readonly<{ children: string }>) {
  return (
    <p className="flex items-start gap-2 rounded-field bg-info-bg px-3 py-2.5 text-label">
      <Info className="mt-0.5 size-4 shrink-0 text-info" aria-hidden="true" />
      <Sentences text={children} />
    </p>
  );
}
