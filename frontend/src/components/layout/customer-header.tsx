'use client';

import {
  Suspense,
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { FileText, Menu, UserRound, X } from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { useSession } from '@/features/auth/hooks/use-session';
import { signOut } from '@/features/auth/stores/session-store';
import type { SessionUser } from '@/features/auth/types/session';
import { LOGIN_PATH } from '@/features/auth/utils/login-redirect';
import {
  useLatestDraftQuote,
  type LatestDraftQuote,
} from '@/features/quotes/hooks/use-latest-draft-quote';
import { cn } from '@/lib/utils';
import {
  CUSTOMER_NAV,
  MY_ACCOUNT_PATH,
  headerLoginHref,
  isAuthFormPage,
  isQuoteEditing,
  navAriaCurrent,
} from './customer-nav';
import { useCurrentNavSection } from './nav-section-store';

const HEADER_CLASS = 'border-b border-border bg-canvas';
const BAR_CLASS =
  'mx-auto flex h-14 w-full max-w-content items-center gap-6 px-4 md:h-16 md:px-8';

/**
 * 고객 헤더 (01 ~ 08, docs/screens.md 2장). 로고 · 견적 받기 · 내 주문 · 견적 · 만들던 견적(최근 견적의 품목 수) · 로그인 상태/로그아웃.
 * 로그인 · 가입 · 비밀번호 찾기에서는 카드가 그 화면의 할 일이라 '로그인'을 두지 않는다 (docs/ui-rules.md 3.16).
 * 휴대폰(md 미만)은 메뉴 버튼으로 여닫고, 열린 메뉴는 본문을 아래로 밀어 겹치지 않는다.
 * 동적 경로(/orders/[orderNo] 등)는 주소가 요청 때 정해져 미리 렌더링할 때는 로고만 있는 헤더를 둔다 (Cache Components)
 */
export function CustomerHeader() {
  return (
    <Suspense
      fallback={
        <header className={HEADER_CLASS}>
          <div className={BAR_CLASS}>
            <HomeLink />
          </div>
        </header>
      }
    >
      <CustomerHeaderContent />
    </Suspense>
  );
}

function CustomerHeaderContent() {
  const pathname = usePathname();
  const navSection = useCurrentNavSection(pathname);
  const { status, user } = useSession();
  const customerId =
    status === 'authenticated' && user?.role === 'CUSTOMER'
      ? user.publicId
      : null;
  // 02 모델 준비 · 제작 조건에서는 부르지 않는다(헤더에 보이지 않는다)
  const draft = useLatestDraftQuote(
    isQuoteEditing(pathname) ? null : customerId,
    pathname,
  );

  const [menuOpen, setMenuOpen] = useState(false);
  const menuId = useId();
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  // 주소가 바뀌면(링크 · 뒤로 가기 · 다른 화면으로 보내기) 휴대폰 메뉴를 닫는다. 렌더 중에 앞 주소와 비교해 맞춘다
  const [menuPath, setMenuPath] = useState(pathname);
  if (menuPath !== pathname) {
    setMenuPath(pathname);
    setMenuOpen(false);
  }

  const [loggingOut, startLogout] = useTransition();
  // 실패한 횟수. 실패할 때마다 안내 띠를 새로 그려 화면 읽기 프로그램이 다시 알리게 한다
  const [logoutFailures, setLogoutFailures] = useState(0);
  // 누른 로그아웃 버튼(넓은 화면 · 휴대폰 메뉴 중 하나). 처리 중에는 버튼이 꺼져 포커스를 잃으므로 실패하면 되돌린다
  const logoutButtonRef = useRef<HTMLButtonElement | null>(null);

  // 로그아웃은 서버가 refresh 쿠키를 지워야 끝난다. 실패하면 로그인 상태 그대로 위의 로그아웃을 다시 누르라고 안내한다 (frontend/README.md)
  // 성공하면 01 로그인으로 새로 연다(와이어프레임 00 버튼별 연결). 메모리에 남은 앞 사용자의 화면 상태도 함께 지운다
  const logout = (event: MouseEvent<HTMLButtonElement>) => {
    logoutButtonRef.current = event.currentTarget;
    startLogout(async () => {
      try {
        await signOut(() => globalThis.location.replace(LOGIN_PATH));
      } catch {
        setLogoutFailures((count) => count + 1);
      }
    });
  };

  // 실패한 뒤 버튼이 다시 켜지면 포커스를 그 버튼으로 돌려, 키보드로 바로 다시 누를 수 있게 한다.
  // 기다리는 동안 고객이 다른 곳으로 옮긴 포커스는 빼앗지 않는다(잃어버린 때만 되돌린다)
  useEffect(() => {
    if (logoutFailures === 0 || loggingOut) return;
    const active = document.activeElement;
    if (!active || active === document.body) logoutButtonRef.current?.focus();
  }, [logoutFailures, loggingOut]);

  const closeMenuOnEscape = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || !menuOpen) return;
    setMenuOpen(false);
    menuButtonRef.current?.focus();
  };

  // 메뉴 안의 링크를 누르면 닫는다. 지금 화면과 같은 주소의 링크는 주소가 그대로라 위 비교로는 닫히지 않는다
  const closeMenuOnLinkClick = (event: MouseEvent<HTMLElement>) => {
    if (event.target instanceof Element && event.target.closest('a')) {
      setMenuOpen(false);
    }
  };

  const account =
    status === 'loading' ? null : user ? (
      <>
        <AccountLink user={user} current={pathname === MY_ACCOUNT_PATH} />
        <Button
          variant="quiet"
          className="px-3"
          loading={loggingOut}
          loadingText="로그아웃 중"
          onClick={logout}
        >
          로그아웃
        </Button>
      </>
    ) : isAuthFormPage(pathname) ? null : (
      <Link
        href={headerLoginHref(pathname)}
        className={cn(buttonVariants({ variant: 'quiet' }), 'px-3')}
      >
        로그인
      </Link>
    );

  return (
    <header className={HEADER_CLASS} onKeyDown={closeMenuOnEscape}>
      <div className={BAR_CLASS}>
        <HomeLink />

        <nav aria-label="주 메뉴" className="hidden self-stretch md:block">
          <ul className="flex h-full gap-5">
            {CUSTOMER_NAV.map((item) => {
              const current = navAriaCurrent(item, pathname, navSection);
              return (
                <li key={item.key} className="flex">
                  <Link
                    href={item.href}
                    aria-current={current}
                    className={cn(
                      'flex items-center border-y-2 border-transparent text-label whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground',
                      current && 'border-b-primary font-bold text-foreground',
                    )}
                  >
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="ml-auto hidden min-w-0 items-center gap-2.5 md:flex">
          {draft && <DraftQuoteLink {...draft} />}
          {account}
        </div>

        <Button
          ref={menuButtonRef}
          size="icon"
          className="ml-auto md:hidden"
          aria-expanded={menuOpen}
          aria-controls={menuId}
          aria-label={menuOpen ? '메뉴 닫기' : '메뉴 열기'}
          onClick={() => setMenuOpen(!menuOpen)}
        >
          {menuOpen ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
        </Button>
      </div>

      <div
        id={menuId}
        hidden={!menuOpen}
        className="border-t border-border md:hidden"
        onClick={closeMenuOnLinkClick}
      >
        <nav aria-label="주 메뉴">
          <ul className="flex flex-col py-2">
            {CUSTOMER_NAV.map((item) => {
              const current = navAriaCurrent(item, pathname, navSection);
              return (
                <li key={item.key}>
                  <Link
                    href={item.href}
                    aria-current={current}
                    className={cn(
                      'flex min-h-12 items-center border-l-2 border-transparent px-4 text-body text-muted-foreground hover:bg-accent hover:text-foreground',
                      current && 'border-l-primary font-bold text-foreground',
                    )}
                  >
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        {/* 아래 칸에 둘 것이 없으면(인증 화면의 비회원) 빈 칸을 그리지 않는다. 세션 확인 중에는 자리를 잡아 둬 칸이 늦게 끼어들지 않게 한다 */}
        {(draft || account || status === 'loading') && (
          <div className="flex flex-col items-start gap-3 border-t border-border px-4 py-3">
            {draft && <DraftQuoteLink {...draft} />}
            {account && (
              <div className="flex w-full min-w-0 items-center gap-2.5">
                {account}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 바로 위 '로그아웃'과 같은 일을 하는 버튼을 또 두지 않고 문구로 가리킨다.
          빨간 바탕과 문구가 알리므로 경고 아이콘도 두지 않는다 (docs/ui-rules.md 2.3 · 5.2) */}
      {logoutFailures > 0 && (
        <div
          key={logoutFailures}
          role="alert"
          className="border-t border-border bg-danger-bg text-danger"
        >
          <p className="mx-auto w-full max-w-content px-4 py-2 text-label md:px-8">
            <Sentences text="로그아웃하지 못했어요. 위의 로그아웃을 다시 눌러주세요." />
          </p>
        </div>
      )}
    </header>
  );
}

/** 서비스 로고. 00-1 홈으로 */
function HomeLink() {
  return (
    <Link
      href="/"
      aria-label="flickdone 홈"
      // 글자 높이(30px)보다 누르는 영역을 키운다(44px)
      className="inline-flex min-h-11 shrink-0 items-center text-section font-extrabold tracking-tight text-foreground"
    >
      flickdone
    </Link>
  );
}

/**
 * 로그인한 계정(아이콘 · 이메일). 고객은 눌러서 내 정보(/me)로 간다.
 * 운영자 · 관리자는 고객 내 정보 화면이 없어(백오피스로 보냄) 글자로만 둔다
 */
function AccountLink({
  user,
  current,
}: Readonly<{ user: SessionUser; current: boolean }>) {
  const content = (
    <>
      <span
        aria-hidden="true"
        className="grid size-8 shrink-0 place-items-center rounded-full border border-border bg-background text-muted-foreground"
      >
        <UserRound className="size-4" />
      </span>
      <span className="min-w-0 truncate">{user.email}</span>
    </>
  );
  if (user.role !== 'CUSTOMER') {
    return (
      <span
        className="flex min-w-0 items-center gap-2.5 text-label text-muted-foreground"
        title={user.email}
      >
        {content}
      </span>
    );
  }
  // 보이는 이메일을 이름 앞에 두고 갈 곳을 덧붙인다(보이는 글자로 부르는 음성 입력도 찾는다)
  return (
    <Link
      href={MY_ACCOUNT_PATH}
      aria-label={`${user.email} 내 정보`}
      aria-current={current ? 'page' : undefined}
      title={user.email}
      className={cn(
        'flex min-h-11 min-w-0 items-center gap-2.5 rounded-button pr-2 text-label text-muted-foreground transition-colors hover:text-foreground',
        current && 'font-bold text-foreground',
      )}
    >
      {content}
    </Link>
  );
}

/**
 * 가장 최근 만들던(DRAFT) 견적의 02 제작 조건으로. 숫자는 그 견적의 품목 수 (와이어프레임 08 헤더).
 * 이름은 보이는 글자 그대로('만들던 견적 2')여야 보이는 글자로 부르는 음성 입력이 찾는다. 숫자의 뜻은 설명(title)으로 덧붙인다
 */
function DraftQuoteLink({ quoteNo, itemsCount }: LatestDraftQuote) {
  return (
    <Link
      href={`/quotes/${encodeURIComponent(quoteNo)}/edit`}
      title={`품목 ${itemsCount}개`}
      className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-button border border-input pr-3 pl-2.5 text-label font-bold whitespace-nowrap text-foreground transition-colors hover:bg-secondary"
    >
      <FileText className="size-4.5" aria-hidden="true" />
      만들던 견적
      <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-button bg-primary px-1.5 text-caption font-bold text-primary-foreground">
        {itemsCount}
      </span>
    </Link>
  );
}
