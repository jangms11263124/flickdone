'use client';

import {
  Suspense,
  useId,
  useRef,
  useState,
  useTransition,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { FileText, Menu, TriangleAlert, UserRound, X } from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { useSession } from '@/features/auth/hooks/use-session';
import { signOut } from '@/features/auth/stores/session-store';
import { LOGIN_PATH } from '@/features/auth/utils/login-redirect';
import {
  useLatestDraftQuote,
  type LatestDraftQuote,
} from '@/features/quotes/hooks/use-latest-draft-quote';
import { cn } from '@/lib/utils';
import {
  CUSTOMER_NAV,
  headerLoginHref,
  isQuoteEditing,
  navAriaCurrent,
} from './customer-nav';
import { useCurrentNavSection } from './nav-section-store';

const HEADER_CLASS = 'border-b border-border bg-canvas';
const BAR_CLASS =
  'mx-auto flex h-14 w-full max-w-content items-center gap-6 px-4 md:h-16 md:px-8';

/**
 * 고객 헤더 (01 ~ 08, docs/screens.md 2장). 로고 · 견적 받기 · 내 주문 · 견적 · 만들던 견적(최근 견적의 품목 수) · 로그인 상태/로그아웃.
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
  // 02 파일 올리기 · 제작 조건에서는 부르지 않는다(헤더에 보이지 않는다)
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
  const [logoutFailed, setLogoutFailed] = useState(false);

  // 로그아웃은 서버가 refresh 쿠키를 지워야 끝난다. 실패하면 로그인 상태 그대로 다시 시도를 안내한다 (frontend/README.md)
  // 성공하면 01 로그인으로 새로 연다(와이어프레임 00 버튼별 연결). 메모리에 남은 앞 사용자의 화면 상태도 함께 지운다
  // 다시 시도하는 동안 실패 안내를 지우지 않는다(안내 안의 다시 시도 버튼이 사라지면 포커스를 잃는다)
  const logout = () => {
    startLogout(async () => {
      try {
        await signOut(() => globalThis.location.replace(LOGIN_PATH));
      } catch {
        setLogoutFailed(true);
      }
    });
  };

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
        <span
          aria-hidden="true"
          className="grid size-8 shrink-0 place-items-center rounded-full border border-border bg-background text-muted-foreground"
        >
          <UserRound className="size-4" />
        </span>
        <span
          className="min-w-0 truncate text-label text-muted-foreground"
          title={user.email}
        >
          {user.email}
        </span>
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
    ) : (
      <Link
        href={headerLoginHref(pathname)}
        aria-current={pathname === LOGIN_PATH ? 'page' : undefined}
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
        <div className="flex flex-col items-start gap-3 border-t border-border px-4 py-3">
          {draft && <DraftQuoteLink {...draft} />}
          {account && (
            <div className="flex w-full min-w-0 items-center gap-2.5">
              {account}
            </div>
          )}
        </div>
      </div>

      {logoutFailed && (
        <div
          role="alert"
          className="border-t border-border bg-danger-bg text-danger"
        >
          <div className="mx-auto flex w-full max-w-content flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 md:px-8">
            <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
            <p className="text-label">
              <Sentences text="로그아웃하지 못했어요. 연결을 확인하고 다시 시도해주세요." />
            </p>
            <Button
              variant="quiet"
              className="px-3 text-danger"
              loading={loggingOut}
              loadingText="로그아웃 중"
              onClick={logout}
            >
              다시 시도
            </Button>
          </div>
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
      className="shrink-0 text-section font-extrabold tracking-tight text-foreground"
    >
      flickdone
    </Link>
  );
}

/** 가장 최근 만들던(DRAFT) 견적의 02 제작 조건으로. 숫자는 그 견적의 품목 수 (와이어프레임 08 헤더) */
function DraftQuoteLink({ quoteNo, itemsCount }: LatestDraftQuote) {
  return (
    <Link
      href={`/quotes/${encodeURIComponent(quoteNo)}/edit`}
      aria-label={`만들던 견적, 품목 ${itemsCount}개`}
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
