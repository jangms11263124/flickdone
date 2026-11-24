import { useId, type RefObject } from 'react';
import Link from 'next/link';
import type { LucideIcon } from 'lucide-react';
import { buttonVariants } from '@/components/ui/button';
import { LOGIN_PATH } from '../utils/login-redirect';

/**
 * 폼 자리를 대신하는 안내(링크 오류 · 다른 계정으로 로그인한 채 끝냄). 할 일이 버튼 하나라 꽉 찬 파랑으로 두고,
 * 아래에 빠져나갈 글자 링크(로그인)를 둔다. 배치는 05 불러오기 실패(quote-load-error)와 같다 (docs/ui-rules.md 2.1 · 2.3 · 3.4).
 * 제출한 뒤에 나타나 폼이 사라지므로 제목으로 포커스를 옮기고, 제목에 설명을 이어 함께 읽힌다.
 * role="alert"를 더하면 같은 안내를 두 번 읽어 두지 않는다. 비밀번호 재설정 · 초대 수락이 함께 쓴다
 */
export function AuthNotice({
  titleRef,
  icon: Icon,
  title,
  description,
  action,
  backToLogin = true,
  loginPath = LOGIN_PATH,
}: Readonly<{
  titleRef: RefObject<HTMLHeadingElement | null>;
  icon: LucideIcon;
  title: string;
  description: string;
  /** onClick은 옮겨 가기 전에 부른다(같은 주소로 가는 링크라 화면이 저절로 바뀌지 않을 때 등) */
  action: { href: string; label: string; onClick?: () => void };
  backToLogin?: boolean;
  /** '로그인으로 돌아가기'가 갈 로그인 창. 관리자 쪽 화면은 관리자 로그인을 준다 */
  loginPath?: string;
}>) {
  const descriptionId = useId();
  return (
    <section
      aria-labelledby="auth-title"
      className="mx-auto grid w-full max-w-sm justify-items-center text-center"
    >
      <span className="grid size-12 place-items-center rounded-full bg-secondary text-muted-foreground">
        <Icon className="size-6" aria-hidden="true" />
      </span>
      <h1
        ref={titleRef}
        id="auth-title"
        tabIndex={-1}
        aria-describedby={descriptionId}
        className="mt-5 text-title font-semibold text-balance outline-none"
      >
        {title}
      </h1>
      <p
        id={descriptionId}
        className="mt-1.5 text-label text-balance text-muted-foreground"
      >
        {description}
      </p>
      <div className="mt-6 grid justify-items-center gap-3">
        <Link
          href={action.href}
          onClick={action.onClick}
          className={buttonVariants({ variant: 'primary' })}
        >
          {action.label}
        </Link>
        {backToLogin && (
          <Link
            href={loginPath}
            className="inline-flex min-h-11 items-center text-label text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
          >
            로그인으로 돌아가기
          </Link>
        )}
      </div>
    </section>
  );
}
