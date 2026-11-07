import type { ReactNode } from 'react';
import Link from 'next/link';
import { Sentences } from '@/components/ui/sentences';
import { cn } from '@/lib/utils';
import { loginHref, signupHref } from '../utils/login-redirect';

type AuthMode = 'login' | 'signup';

/**
 * 로그인 · 가입하기 버튼과 소셜 버튼이 같이 쓰는 모양 (카카오 가이드의 모서리 12px = 입력 칸 모서리 토큰, 높이 48px.
 * docs/screens.md 5장 17번)
 */
export const AUTH_BUTTON_SHAPE = 'min-h-12 w-full rounded-field';

const TABS = [
  { mode: 'login', label: '로그인', href: loginHref },
  { mode: 'signup', label: '회원가입', href: signupHref },
] as const;

type AuthCardProps = {
  mode: AuthMode;
  /** 로그인 뒤 돌아갈 주소. 탭으로 로그인 · 가입을 오갈 때 이어 붙인다 */
  next: string | null;
  children: ReactNode;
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

/** 로그인(01) · 회원가입(01-2) 공통 카드: 위 탭과 제목 */
export function AuthCard({ mode, next, children }: Readonly<AuthCardProps>) {
  return (
    <AuthFrame>
      <nav aria-label="로그인 · 회원가입 전환">
        <ul className="grid grid-cols-2 border-b border-input">
          {TABS.map((tab) => {
            const current = tab.mode === mode;
            return (
              <li key={tab.mode}>
                <Link
                  href={tab.href(next)}
                  aria-current={current ? 'page' : undefined}
                  className={cn(
                    '-mb-px flex min-h-11 items-center justify-center border-b-2 text-label transition-colors',
                    current
                      ? 'border-primary font-semibold text-foreground'
                      : 'border-transparent text-muted-foreground hover:text-foreground',
                  )}
                >
                  {tab.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <h1 id="auth-title" className="text-section">
        {mode === 'login' ? '로그인' : '회원가입'}
      </h1>
      {children}
    </AuthFrame>
  );
}

/**
 * 제출 버튼 위 실패 알림 (칸 하나에 붙일 수 없는 서버 오류). 문장마다 줄을 바꾼다.
 * 빨간 바탕과 문구가 이미 알리므로 경고 아이콘은 두지 않는다 (docs/ui-rules.md 5.2)
 */
export function FormAlert({ children }: Readonly<{ children: string }>) {
  return (
    <p
      role="alert"
      className="rounded-field bg-danger-bg p-3 text-label text-danger"
    >
      <Sentences text={children} />
    </p>
  );
}
