import type { ReactNode } from 'react';
import Link from 'next/link';
import { TriangleAlert } from 'lucide-react';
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
 * 로그인(01) · 회원가입(01-2) 공통 카드: 위 탭과 제목.
 * 휴대폰(sm 미만)은 테두리 · 배경 · 안쪽 여백을 빼 입력 칸이 화면 폭을 쓴다
 */
export function AuthCard({ mode, next, children }: Readonly<AuthCardProps>) {
  return (
    <section
      aria-labelledby="auth-title"
      className="mx-auto grid w-full max-w-110 gap-5 sm:rounded-card sm:border sm:border-border sm:bg-card sm:p-6 md:p-8"
    >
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
    </section>
  );
}

/** 제출 버튼 위 실패 알림 (칸 하나에 붙일 수 없는 서버 오류). 문장마다 줄을 바꾼다 */
export function FormAlert({ children }: Readonly<{ children: string }>) {
  return (
    <p
      role="alert"
      className="flex items-start gap-2 rounded-field bg-danger-bg p-3 text-label text-danger"
    >
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <Sentences text={children} />
    </p>
  );
}
