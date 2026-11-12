'use client';

import {
  Suspense,
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  ChevronDown,
  ClipboardList,
  FilePenLine,
  FilePlus,
  LogOut,
  Menu,
  UserRound,
  X,
} from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { ThemeSelect } from '@/features/theme/theme-select';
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
  type CustomerNavItem,
} from './customer-nav';
import { FlickdoneLogo } from './flickdone-logo';
import { useCurrentNavSection } from './nav-section-store';

const HEADER_CLASS = 'relative border-b border-border bg-canvas';
const BAR_CLASS =
  'mx-auto flex h-14 w-full max-w-content items-center gap-6 px-4 md:h-16 md:px-8';
// 계정 메뉴 한 줄. 휴대폰은 머리글 아래 전체 폭 목록, 넓은 화면은 펼침 상자 안 줄(모서리는 상자 card 16px에서 안쪽 여백 6px를 뺀 10px)
const ITEM_CLASS =
  'flex min-h-12 w-full items-center gap-3 px-4 text-body text-foreground transition-colors hover:bg-secondary md:min-h-11 md:rounded-[calc(var(--radius-card)_-_6px)] md:px-3';
const ITEM_CURRENT_CLASS =
  'bg-accent font-bold text-accent-foreground hover:bg-accent';
const ITEM_ICON_CLASS = 'size-5 shrink-0 text-muted-foreground';

const NAV_ICONS: Record<CustomerNavItem['key'], typeof FilePlus> = {
  quote: FilePlus,
  history: ClipboardList,
};

/**
 * 고객 헤더 (01 ~ 08, docs/screens.md 2장). 로고와 계정 메뉴만 둔다 (docs/ui-rules.md 3.20).
 * 로그인하면 '내 계정' 하나를 눌러 견적 받기 · 만들던 견적 · 내 주문 · 견적 · 내 정보 · 로그아웃을 펼친다.
 * 비회원은 주 메뉴와 '로그인'을 그대로 두고, 휴대폰(md 미만)은 메뉴 버튼으로 여닫는다.
 * 로그인 · 가입 · 비밀번호 찾기에서는 카드가 그 화면의 할 일이라 '로그인'을 두지 않는다 (docs/ui-rules.md 3.16).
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

  const headerRef = useRef<HTMLElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuId = useId();
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  // 주소가 바뀌면(링크 · 뒤로 가기 · 다른 화면으로 보내기) 메뉴를 닫는다. 렌더 중에 앞 주소와 비교해 맞춘다
  // 로그인 · 로그아웃(세션 만료 포함)으로 메뉴 종류가 바뀌어도 닫는다. 누르지 않은 다른 메뉴가 펼쳐진 채 나타나지 않게 한다
  const signedIn = status === 'authenticated';
  const [menuPath, setMenuPath] = useState(pathname);
  const [menuSignedIn, setMenuSignedIn] = useState(signedIn);
  if (menuPath !== pathname || menuSignedIn !== signedIn) {
    setMenuPath(pathname);
    setMenuSignedIn(signedIn);
    setMenuOpen(false);
  }

  // 머리글 바깥을 누르면 닫는다
  useEffect(() => {
    if (!menuOpen) return;
    const closeOnOutside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        headerRef.current?.contains(event.target)
      ) {
        return;
      }
      setMenuOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutside);
    return () => document.removeEventListener('pointerdown', closeOnOutside);
  }, [menuOpen]);

  const [loggingOut, startLogout] = useTransition();
  // 실패한 횟수. 실패할 때마다 안내 띠를 새로 그려 화면 읽기 프로그램이 다시 알리게 한다
  const [logoutFailures, setLogoutFailures] = useState(0);
  // 누른 로그아웃 버튼. 처리 중에는 버튼이 꺼져 포커스를 잃으므로 실패하면 되돌린다
  const logoutButtonRef = useRef<HTMLButtonElement | null>(null);

  // 로그아웃은 서버가 refresh 쿠키를 지워야 끝난다. 실패하면 로그인 상태 그대로 메뉴를 열어 둔 채 로그아웃을 다시 누르라고 안내한다 (frontend/README.md)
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

  // Tab으로 머리글 밖(본문)으로 나가면 닫는다. 열린 상자가 본문을 가린 채 남지 않게 한다
  const closeMenuOnFocusOut = (event: FocusEvent<HTMLElement>) => {
    const next = event.relatedTarget;
    if (
      menuOpen &&
      next instanceof Node &&
      !event.currentTarget.contains(next)
    ) {
      setMenuOpen(false);
    }
  };

  // 메뉴 안의 링크를 누르면 닫는다. 지금 화면과 같은 주소의 링크는 주소가 그대로라 위 비교로는 닫히지 않는다
  const closeMenuOnLinkClick = (event: MouseEvent<HTMLElement>) => {
    if (event.target instanceof Element && event.target.closest('a')) {
      setMenuOpen(false);
    }
  };

  // 로그인한 사람(내 계정 메뉴) · 비회원(주 메뉴 · 로그인). 세션을 확인하는 동안은 둘 다 아니다
  const member = status === 'loading' ? null : user;
  const guest = status !== 'loading' && !user;
  const loginLink =
    guest && !isAuthFormPage(pathname) ? (
      <Link
        href={headerLoginHref(pathname)}
        className={cn(buttonVariants({ variant: 'quiet' }), 'px-3')}
      >
        로그인
      </Link>
    ) : null;

  return (
    <header
      ref={headerRef}
      className={HEADER_CLASS}
      onKeyDown={closeMenuOnEscape}
      onBlur={closeMenuOnFocusOut}
    >
      <div className={BAR_CLASS}>
        <HomeLink />

        {guest && (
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
        )}

        <div className="ml-auto flex min-w-0 items-center gap-2.5">
          <ThemeSelect className="hidden md:block" />
          {loginLink && <div className="hidden md:block">{loginLink}</div>}
          {member ? (
            <AccountButton
              buttonRef={menuButtonRef}
              open={menuOpen}
              menuId={menuId}
              onToggle={() => setMenuOpen(!menuOpen)}
            />
          ) : guest ? (
            <Button
              ref={menuButtonRef}
              size="icon"
              className="md:hidden"
              aria-expanded={menuOpen}
              aria-controls={menuId}
              aria-label={menuOpen ? '메뉴 닫기' : '메뉴 열기'}
              onClick={() => setMenuOpen(!menuOpen)}
            >
              {menuOpen ? (
                <X aria-hidden="true" />
              ) : (
                <Menu aria-hidden="true" />
              )}
            </Button>
          ) : null}
        </div>
      </div>

      <ThemeSelect className="mx-4 mb-2 ml-auto md:hidden" />
      {member ? (
        // 휴대폰은 머리글 아래로 펼쳐 본문을 밀고(겹치지 않게), 넓은 화면은 '내 계정' 아래 오른쪽에 상자로 띄운다
        <div
          id={menuId}
          hidden={!menuOpen}
          className="border-t border-border md:pointer-events-none md:absolute md:inset-x-0 md:top-full md:z-40 md:border-t-0"
          onClick={closeMenuOnLinkClick}
        >
          <div className="md:mx-auto md:flex md:max-w-content md:justify-end md:px-8">
            <div className="py-2 md:pointer-events-auto md:mt-2 md:w-72 md:rounded-card md:border md:border-border md:bg-popover md:p-1.5 md:shadow-dialog">
              <AccountMenu
                user={member}
                pathname={pathname}
                navSection={navSection}
                draft={draft}
                loggingOut={loggingOut}
                onLogout={logout}
              />
            </div>
          </div>
        </div>
      ) : (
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
          {/* 아래 칸에 둘 것이 없으면(인증 화면의 비회원) 빈 칸을 그리지 않는다 */}
          {loginLink && (
            <div className="border-t border-border px-4 py-3">{loginLink}</div>
          )}
        </div>
      )}

      {/* 메뉴 안 '로그아웃'과 같은 일을 하는 버튼을 또 두지 않고 문구로 가리킨다. 메뉴는 열어 두고,
          닫힌 뒤에도 찾아갈 수 있게 '위의'가 아니라 '내 계정에서'라고 쓴다.
          빨간 바탕과 문구가 알리므로 경고 아이콘도 두지 않는다 (docs/ui-rules.md 2.3 · 5.2) */}
      {logoutFailures > 0 && (
        <div
          key={logoutFailures}
          role="alert"
          className="border-t border-border bg-danger-bg text-danger"
        >
          <p className="mx-auto w-full max-w-content px-4 py-2 text-label md:px-8">
            <Sentences text="로그아웃하지 못했어요. 내 계정에서 로그아웃을 다시 눌러주세요." />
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
      // 로고(36 · 40px)보다 누르는 영역을 키운다(44px)
      className="inline-flex min-h-11 shrink-0 items-center"
    >
      {/* 흰 한 색. 파랑은 누르는 것 · 지금 화면 표시에 쓰여 로고와 겹치지 않게 한다 (docs/ui-rules.md 3.20) */}
      <FlickdoneLogo className="h-9 w-auto text-foreground md:h-10" />
    </Link>
  );
}

/** 로그인한 계정의 메뉴 버튼. 머리글에는 이메일 대신 '내 계정'을 보인다(이메일은 메뉴 안 맨 위) */
function AccountButton({
  buttonRef,
  open,
  menuId,
  onToggle,
}: Readonly<{
  buttonRef: RefObject<HTMLButtonElement | null>;
  open: boolean;
  menuId: string;
  onToggle: () => void;
}>) {
  return (
    <button
      ref={buttonRef}
      type="button"
      data-account-toggle
      aria-expanded={open}
      aria-controls={menuId}
      onClick={onToggle}
      className={cn(
        'flex min-h-11 min-w-0 items-center gap-2 rounded-button py-1 pr-3 pl-1 text-label font-semibold whitespace-nowrap text-foreground transition-colors hover:bg-secondary',
        open && 'bg-secondary',
      )}
    >
      <span
        aria-hidden="true"
        className="grid size-8 shrink-0 place-items-center rounded-full border border-border bg-background text-muted-foreground"
      >
        <UserRound className="size-4" />
      </span>
      내 계정
      <ChevronDown
        aria-hidden="true"
        className={cn(
          'size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none',
          open && 'rotate-180',
        )}
      />
    </button>
  );
}

/**
 * 계정 메뉴 안. 할 일(견적 받기 · 만들던 견적 · 내 주문 · 견적)과 계정(내 정보 · 로그아웃)을 선으로 나눈다.
 * 운영자 · 관리자는 고객 내 정보 화면이 없어(백오피스로 보냄) 내 정보를 두지 않는다
 */
function AccountMenu({
  user,
  pathname,
  navSection,
  draft,
  loggingOut,
  onLogout,
}: Readonly<{
  user: SessionUser;
  pathname: string;
  navSection: CustomerNavItem['key'] | null;
  draft: LatestDraftQuote | null;
  loggingOut: boolean;
  onLogout: (event: MouseEvent<HTMLButtonElement>) => void;
}>) {
  const [quote, history] = CUSTOMER_NAV;
  const navItem = (item: CustomerNavItem) => (
    <NavItemLink
      item={item}
      current={navAriaCurrent(item, pathname, navSection)}
    />
  );
  const meCurrent = pathname === MY_ACCOUNT_PATH;
  return (
    <>
      {/* 어느 계정으로 로그인했는지. 머리글에는 두지 않고 여기에만 작게 둔다 */}
      <p
        className="truncate px-4 pt-1 pb-2 text-caption text-muted-foreground md:px-3"
        title={user.email}
      >
        {user.email}
      </p>
      {/* 견적 받기 → 만들던 견적 → 내 주문 · 견적: 새로 시작 · 이어 하기 · 지난 것 순서 */}
      <nav aria-label="주 메뉴">
        <ul>
          {navItem(quote)}
          {draft && <DraftQuoteItem {...draft} />}
          {navItem(history)}
        </ul>
      </nav>
      <hr className="my-1.5 border-border" />
      <ul>
        {user.role === 'CUSTOMER' && (
          <li>
            <Link
              href={MY_ACCOUNT_PATH}
              aria-current={meCurrent ? 'page' : undefined}
              className={cn(ITEM_CLASS, meCurrent && ITEM_CURRENT_CLASS)}
            >
              <UserRound
                aria-hidden="true"
                className={cn(ITEM_ICON_CLASS, meCurrent && 'text-current')}
              />
              내 정보
            </Link>
          </li>
        )}
        <li>
          <button
            type="button"
            disabled={loggingOut}
            aria-busy={loggingOut || undefined}
            onClick={onLogout}
            className={cn(ITEM_CLASS, 'disabled:cursor-wait')}
          >
            <LogOut aria-hidden="true" className={ITEM_ICON_CLASS} />
            {loggingOut ? '로그아웃 중' : '로그아웃'}
          </button>
        </li>
      </ul>
    </>
  );
}

function NavItemLink({
  item,
  current,
}: Readonly<{
  item: CustomerNavItem;
  current: 'page' | 'true' | undefined;
}>) {
  const Icon = NAV_ICONS[item.key];
  return (
    <li>
      <Link
        href={item.href}
        aria-current={current}
        className={cn(ITEM_CLASS, current && ITEM_CURRENT_CLASS)}
      >
        <Icon
          aria-hidden="true"
          className={cn(ITEM_ICON_CLASS, current && 'text-current')}
        />
        {item.label}
      </Link>
    </li>
  );
}

/**
 * 가장 최근 만들던(DRAFT) 견적의 02 제작 조건으로. 숫자는 그 견적의 품목 수 (와이어프레임 08 헤더).
 * 이름은 보이는 글자 그대로('만들던 견적 2')여야 보이는 글자로 부르는 음성 입력이 찾는다. 숫자의 뜻은 설명(title)으로 덧붙인다
 */
function DraftQuoteItem({ quoteNo, itemsCount }: LatestDraftQuote) {
  return (
    <li>
      <Link
        href={`/quotes/${encodeURIComponent(quoteNo)}/edit`}
        title={`품목 ${itemsCount}개`}
        className={ITEM_CLASS}
      >
        <FilePenLine aria-hidden="true" className={ITEM_ICON_CLASS} />
        만들던 견적
        <span className="ml-auto inline-flex h-5 min-w-5 items-center justify-center rounded-button bg-primary px-1.5 text-caption font-bold text-primary-foreground">
          {itemsCount}
        </span>
      </Link>
    </li>
  );
}
