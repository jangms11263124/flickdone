import { useId } from 'react';
import Image from 'next/image';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

const PROVIDERS = [
  { name: 'Google', icon: '/icons/google.svg' },
  { name: '카카오', icon: '/icons/kakao.svg' },
] as const;

type SocialSignInProps = { action: '로그인' | '가입' };

/**
 * "또는" 아래 Google · 카카오 버튼. 소셜 로그인 · 가입은 P1이라 "준비 중"으로 보이되 누를 수 없고,
 * 못 누르는 이유를 아래에 함께 보여 준다 (docs/screens.md 4장 · 5장 15번)
 */
export function SocialSignIn({ action }: Readonly<SocialSignInProps>) {
  const reasonId = useId();
  const verb = action === '로그인' ? '계속하기' : '가입하기';

  return (
    <div className="grid gap-3">
      <p className="flex items-center gap-3 text-caption text-muted-foreground">
        <span aria-hidden="true" className="h-px flex-1 bg-border" />
        또는
        <span aria-hidden="true" className="h-px flex-1 bg-border" />
      </p>
      {PROVIDERS.map((provider) => (
        <Button
          key={provider.name}
          disabled
          aria-describedby={reasonId}
          className="w-full"
        >
          <Image src={provider.icon} alt="" width={18} height={18} />
          {provider.name}로 {verb}
          <Badge>준비 중</Badge>
        </Button>
      ))}
      <p id={reasonId} className="text-caption text-muted-foreground">
        Google · 카카오 {action}은 준비 중이에요. 지금은 이메일로 {action}해
        주세요.
      </p>
    </div>
  );
}
