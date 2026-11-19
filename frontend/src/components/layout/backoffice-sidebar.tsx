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
import {
  AudioLines,
  ChartColumn,
  Inbox,
  Layers,
  LogOut,
  Menu,
  Package,
  SlidersHorizontal,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { ThemeToggle } from '@/features/theme/theme-toggle';
import { useSession } from '@/features/auth/hooks/use-session';
import { signOut } from '@/features/auth/stores/session-store';
import {
  BACKOFFICE_HOME_PATH,
  BACKOFFICE_LOGIN_PATH,
} from '@/features/auth/utils/login-redirect';
import { cn } from '@/lib/utils';
import { FlickdoneLogo } from './flickdone-logo';
import {
  ROLE_LABEL,
  backofficeNavCurrent,
  backofficeNavFor,
  type BackofficeNavItem,
} from './backoffice-nav';

const ASIDE_CLASS =
  'border-b border-sidebar-border bg-sidebar text-sidebar-foreground lg:sticky lg:top-0 lg:flex lg:h-dvh lg:w-60 lg:shrink-0 lg:flex-col lg:border-r lg:border-b-0';
const BRAND_ROW_CLASS =
  'flex h-14 items-center gap-2 px-4 lg:h-auto lg:px-5 lg:pt-6 lg:pb-4';

const NAV_ICON: Record<BackofficeNavItem['key'], LucideIcon> = {
  reviews: Inbox,
  orders: Package,
  dashboard: ChartColumn,
  exhibits: AudioLines,
  masters: Layers,
  'review-rules': SlidersHorizontal,
  users: Users,
};

/**
 * 백오피스 사이드바 (09 ~ 13, Figma 백오피스 Sidebar, docs/screens.md 2장).
 * 로고 · 라이트 · 다크 스위치 · 업무 메뉴 · 관리 메뉴(관리자만) · 계정 영역(이름 · 역할, 이메일) · 로그아웃.
 * 넓은 화면(lg 이상)은 왼쪽에 붙어 있고, 좁은 화면은 위쪽 막대의 메뉴 버튼으로 여닫는다. 열린 메뉴는 본문을 아래로 밀어 겹치지 않는다.
 * 동적 경로는 주소가 요청 때 정해져 미리 렌더링할 때는 로고만 있는 사이드바를 둔다 (Cache Components, 고객 헤더와 같은 처리)
 */
export function BackofficeSidebar() {
  return (
    <Suspense
      fallback={
        <aside className={ASIDE_CLASS}>
          <div className={BRAND_ROW_CLASS}>
            <BrandLink />
          </div>
        </aside>
      }
    >
      <BackofficeSidebarContent />
    </Suspense>
  );
}

function BackofficeSidebarContent() {
  const pathname = usePathname();
  const { status, user } = useSession();
  const groups = backofficeNavFor(user?.role);

  const [menuOpen, setMenuOpen] = useState(false);
  const menuId = useId();
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  // 주소가 바뀌면 좁은 화면 메뉴를 닫는다. 렌더 중에 앞 주소와 비교해 맞춘다 (고객 헤더와 같은 방식)
  const [menuPath, setMenuPath] = useState(pathname);
  if (menuPath !== pathname) {
    setMenuPath(pathname);
    setMenuOpen(false);
  }

  const [loggingOut, startLogout] = useTransition();
  const [logoutFailed, setLogoutFailed] = useState(false);

  // 로그아웃은 서버가 refresh 쿠키를 지워야 끝난다. 실패하면 로그인 상태 그대로 다시 시도를 안내하고,
  // 성공하면 관리자 로그인으로 새로 연다 (고객 헤더와 같은 처리, frontend/README.md)
  const logout = () => {
    startLogout(async () => {
      try {
        await signOut(() => globalThis.location.replace(BACKOFFICE_LOGIN_PATH));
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

  const roleLabel =
    user && user.role !== 'CUSTOMER' ? ROLE_LABEL[user.role] : null;

  return (
    <aside className={ASIDE_CLASS} onKeyDown={closeMenuOnEscape}>
      <div className={BRAND_ROW_CLASS}>
        <BrandLink />
        {/* 라이트 · 다크는 고객 머리글과 같은 해 · 달 스위치로 로고 줄 오른쪽에 둔다 (docs/ui-rules.md 3.20) */}
        <ThemeToggle className="ml-auto" />
        <Button
          ref={menuButtonRef}
          size="icon"
          variant="quiet"
          className="lg:hidden"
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
        className={cn(
          'flex-col border-t border-sidebar-border lg:flex lg:min-h-0 lg:flex-1 lg:border-t-0',
          menuOpen ? 'flex' : 'hidden',
        )}
        onClick={closeMenuOnLinkClick}
      >
        <nav
          aria-label="백오피스 메뉴"
          className="flex flex-col gap-4 px-3 py-3 lg:flex-1 lg:overflow-y-auto lg:py-2"
        >
          {groups.map((group) => (
            <div key={group.key}>
              <p
                id={`${menuId}-${group.key}`}
                className="px-3 pb-1 text-caption font-bold text-muted-foreground"
              >
                {group.label}
              </p>
              <ul
                aria-labelledby={`${menuId}-${group.key}`}
                className="flex flex-col gap-0.5"
              >
                {group.items.map((item) => {
                  const current = backofficeNavCurrent(item, pathname);
                  const Icon = NAV_ICON[item.key];
                  return (
                    <li key={item.key}>
                      <Link
                        href={item.href}
                        aria-current={current}
                        className={cn(
                          'flex min-h-11 items-center gap-3 rounded-field px-3 text-label text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground',
                          current &&
                            'bg-sidebar-accent font-bold text-sidebar-accent-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
                        )}
                      >
                        <Icon className="size-5 shrink-0" aria-hidden="true" />
                        {item.label}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        {status !== 'loading' && user && (
          <div className="flex flex-col gap-1 border-t border-sidebar-border px-3 py-3">
            <div className="min-w-0 px-3 py-1">
              <p className="flex min-w-0 items-center gap-1 text-label">
                {user.name && (
                  <>
                    <span className="truncate font-bold">{user.name}</span>
                    <span aria-hidden="true" className="text-muted-foreground">
                      ·
                    </span>
                  </>
                )}
                {roleLabel && (
                  <span className="shrink-0 text-muted-foreground">
                    {roleLabel}
                  </span>
                )}
              </p>
              <p
                className="truncate text-caption text-muted-foreground"
                title={user.email}
              >
                {user.email}
              </p>
            </div>
            {logoutFailed && (
              <p
                role="alert"
                className="mx-1 rounded-field bg-danger-bg px-3 py-2 text-caption text-danger"
              >
                <Sentences text="로그아웃하지 못했어요. 연결을 확인하고 다시 시도해주세요." />
              </p>
            )}
            <Button
              variant="quiet"
              className="justify-start px-3"
              loading={loggingOut}
              loadingText="로그아웃 중"
              onClick={logout}
            >
              <LogOut aria-hidden="true" />
              로그아웃
            </Button>
          </div>
        )}
      </div>
    </aside>
  );
}

/**
 * 로고. 운영자 · 관리자의 첫 화면(09 견적 검토)으로.
 * 고객 헤더와 같은 기업 로고(테두리 상자 안 'flick / DONE')를 흰 한 색으로 두고 옆에 '백오피스'를 붙인다 (docs/ui-rules.md 3.20).
 * 그림은 읽지 않고 링크 이름으로 읽힌다
 */
function BrandLink() {
  return (
    <Link
      href={BACKOFFICE_HOME_PATH}
      aria-label="flickdone 백오피스 첫 화면"
      className="flex shrink-0 items-center gap-2.5"
    >
      <FlickdoneLogo className="h-9 w-auto text-foreground" />
      <span className="text-label font-semibold text-muted-foreground">
        백오피스
      </span>
    </Link>
  );
}
