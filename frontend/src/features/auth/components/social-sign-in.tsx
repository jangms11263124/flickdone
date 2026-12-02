import { useId } from 'react';
import Image from 'next/image';
import { cn } from '@/lib/utils';
import { AUTH_BUTTON_SHAPE } from './auth-card';

type SocialSignInProps = { action: '로그인' | '가입' };

// 두 회사 가이드의 색 · 모양만 쓴다. 다른 색으로 바꾸거나 한쪽만 강조하면 안 된다.
// 색은 tokens.json의 google · kakao 토큰(라이트 · 다크 값과 글자 대비 검사 포함)에 있다.
// 문구는 로그인 · 가입 화면 모두 "~로 시작하기"로 맞춘다(카카오싱크가 허용하는 문구가 "카카오로 시작하기"뿐이라 Google도 같은 꼴로)
// - Google: 라이트 · 다크 테마 색, 원래 색 G 로고 (Sign in with Google Branding Guidelines)
// - 카카오: 카카오싱크 — 바탕 #FEE500, 심볼 #000000 90%, 글자 #191919, 모서리 12px.
//   일반 카카오 로그인으로 붙이면 문구를 "카카오 로그인", 글자를 #000000 85%로 바꾼다 (docs/screens.md 4장)
/** Google · 카카오 OAuth를 붙였는가 (기업이 연결하면 true) */
const SOCIAL_SIGN_IN_READY = false;

const PROVIDERS = [
  {
    key: 'google',
    icon: '/icons/google.svg',
    label: 'Google로 시작하기',
    className: 'border border-google-border bg-google text-google-text',
  },
  {
    key: 'kakao',
    icon: '/icons/kakao.svg',
    label: '카카오로 시작하기',
    className: 'bg-kakao text-kakao-text',
  },
] as const;

/**
 * "또는" 아래 Google · 카카오 버튼. 우리 팀은 버튼만 두고 OAuth 연결은 기업(오리누)이 나중에 한다.
 * 그때까지는 숨긴다(SOCIAL_SIGN_IN_READY). 켜면 누를 수 있게 붙이기 전까지 못 누르는 이유를 버튼 아래 한 줄로 알린다 (docs/screens.md 4장 · 5장 15번).
 * 두 가이드 모두 누를 수 없는 상태의 색은 정하지 않아 공식 색을 그대로 둔다
 */
export function SocialSignIn({ action }: Readonly<SocialSignInProps>) {
  const reasonId = useId();
  // 누를 수 없는 노란 버튼이 진짜 로그인 · 가입 버튼보다 눈에 띄어(디자인 검토 2026-11-10),
  // OAuth를 붙일 때까지 '또는'과 두 버튼을 모두 숨긴다. 붙이면 SOCIAL_SIGN_IN_READY만 true로 바꾼다
  if (!SOCIAL_SIGN_IN_READY) return null;

  return (
    <div className="grid gap-3">
      <p className="flex items-center gap-3 text-caption text-muted-foreground">
        <span aria-hidden="true" className="h-px flex-1 bg-border" />
        {/* 띄우지 않고 붙인다 */}또는{/* 띄우지 않고 붙인다 */}
        <span aria-hidden="true" className="h-px flex-1 bg-border" />
      </p>
      {PROVIDERS.map((provider) => (
        <button
          key={provider.key}
          type="button"
          disabled
          aria-describedby={reasonId}
          className={cn(
            AUTH_BUTTON_SHAPE,
            'inline-flex cursor-not-allowed items-center justify-center gap-2 px-3 text-label font-semibold',
            provider.className,
          )}
        >
          <Image src={provider.icon} alt="" width={18} height={18} />
          {provider.label}
        </button>
      ))}
      <p
        id={reasonId}
        className="text-center text-caption text-muted-foreground"
      >
        Google · 카카오 {action}은 준비 중이에요.
      </p>
    </div>
  );
}
