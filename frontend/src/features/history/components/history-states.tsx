import Link from 'next/link';
import { Button, buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** 처음부터 있는 상태 영역. 새로 끼워 넣은 영역은 바뀐 문구를 읽지 않을 수 있어 목록 위에 늘 둔다 */
export function HistoryStatus({ message }: Readonly<{ message: string }>) {
  return <output className="sr-only">{message}</output>;
}

/**
 * 목록 자리를 대신하는 안내(빈 목록 · 불러오기 실패): 05 견적서 불러오기 실패(quote-load-error.tsx)처럼
 * 상자 없이 여백만 두고 가운데에 제목 · 설명 · 버튼을 둔다 (docs/ui-rules.md 3.4).
 * 글자 크기 · 간격은 08이 쓰던 값 그대로다(제목 위 아이콘을 둘지는 정하지 않음, 9.3)
 */
const NOTICE = 'grid justify-items-center gap-2 px-4 py-12 text-center';

/**
 * 목록을 불러오는 중 (보이는 문구). 화면 읽기 프로그램에는 HistoryStatus가 읽어 준다.
 * 빈 목록 · 실패 안내와 같은 자리(가운데)에 두어, 불러온 뒤 안내로 바뀌어도 글자가 옮겨 다니지 않는다 (S15P31D110-351)
 */
export function HistoryLoading({ label }: Readonly<{ label: string }>) {
  return (
    <p
      aria-hidden="true"
      className={cn(NOTICE, 'text-body text-muted-foreground')}
    >
      {label}
    </p>
  );
}

/**
 * 조건을 건 목록 바로 위 한 줄: 몇 건인지와 건 조건, 오른쪽에 조건 지우기 (S15P31D110-351).
 * 결과가 없을 때는 결과 없음 안내가 같은 일을 하므로 줄이 있을 때만 둔다.
 * 건수는 HistoryStatus가 읽어 주어 화면 읽기 프로그램에는 조건만 읽힌다
 */
export function HistoryResultBar({
  total,
  conditions,
  resetHref,
  conditionsOnPhone = true,
}: Readonly<{
  total: number;
  /** 건 조건 한 줄 (예: '입금 대기 · 검색어 gear') */
  conditions: string | undefined;
  resetHref: string;
  /** 휴대폰에서도 조건을 보일지. 접힌 조회 조건 줄이 조건을 보이는 주문 탭은 false */
  conditionsOnPhone?: boolean;
}>) {
  return (
    <div className="flex items-center justify-between gap-3">
      <p className="min-w-0 truncate text-label text-muted-foreground tabular-nums">
        <span aria-hidden="true" className="font-semibold text-foreground">
          {total.toLocaleString('ko-KR')}건
        </span>
        {conditions && (
          // 휴대폰에서 접힌 조회 조건 줄이 이미 조건을 보이면(주문 탭) 여기서는 건수만
          <span className={cn(conditionsOnPhone || 'max-md:hidden')}>
            <span aria-hidden="true"> · </span>
            <span className="sr-only">조건 </span>
            {conditions}
          </span>
        )}
      </p>
      <Link
        href={resetHref}
        className="inline-flex min-h-11 shrink-0 items-center text-label font-semibold underline underline-offset-4 hover:text-primary"
      >
        조건 지우기
      </Link>
    </div>
  );
}

/**
 * 목록을 불러오지 못함. 같은 조건으로 다시 부른다. 빈 목록 안내와 같은 모양으로 두고
 * 할 일이 다시 시도 하나뿐이라 꽉 찬 파랑으로 둔다 (화면 전체 실패, docs/ui-rules.md 2.1 · 2.3. 05 견적서 불러오기 실패와 같은 문구)
 */
export function HistoryLoadError({
  message,
  onRetry,
}: Readonly<{
  message: string;
  onRetry: () => void;
}>) {
  return (
    <div role="alert" className={NOTICE}>
      <h2 className="text-title font-semibold">{message}</h2>
      <p className="text-body text-muted-foreground">
        잠시 후 다시 시도해주세요
      </p>
      <Button variant="primary" onClick={onRetry} className="mt-2">
        다시 시도
      </Button>
    </div>
  );
}

/** 빈 목록: 무엇이 비었는지와 다음에 할 일 하나 (와이어프레임 14 C. 빈 상태). 제목은 목록 자리의 소제목(h2)이다 */
export function HistoryEmpty({
  title,
  description,
  action,
}: Readonly<{
  title: string;
  description?: string;
  /** primary: 처음 쓰는 고객의 다음 할 일(견적 받기). 조건 초기화 · 첫 쪽으로는 기본 버튼 */
  action: { label: string; href: string; primary?: boolean };
}>) {
  return (
    <div className={NOTICE}>
      <h2 className="text-title font-semibold">{title}</h2>
      {description && (
        <p className="text-body break-keep text-muted-foreground wrap-anywhere">
          {description}
        </p>
      )}
      <Link
        href={action.href}
        className={buttonVariants({
          variant: action.primary ? 'primary' : 'secondary',
          className: 'mt-2',
        })}
      >
        {action.label}
      </Link>
    </div>
  );
}

/**
 * 받은 줄이 없을 때. 2페이지부터인데 전체 건수가 있으면 없는 페이지(주소를 고침 · 그사이 줄어듦)라 첫 페이지로,
 * 조건을 걸었으면 건 조건을 다시 보이고 조건 없이 전체 보기, 아니면 처음 쓰는 고객이라 견적 받기 (와이어프레임 14 C. 빈 상태 · 검색 결과 없음)
 */
export function HistoryNoResults({
  noun,
  emptyTitle,
  page,
  total,
  filtered,
  conditions,
  resetHref,
  firstPageHref,
}: Readonly<{
  /** '주문' · '견적' */
  noun: string;
  /** 아직 하나도 없을 때 제목 */
  emptyTitle: string;
  page: number;
  total: number;
  filtered: boolean;
  /** 건 조건 한 줄 (예: '입금 대기 · gear'). 결과가 없을 때 무엇으로 찾았는지 보인다 */
  conditions?: string;
  resetHref: string;
  firstPageHref: string;
}>) {
  if (page > 1 && total > 0) {
    return (
      <HistoryEmpty
        title={`이 페이지에는 ${noun}이 없어요`}
        action={{ label: '첫 페이지로', href: firstPageHref }}
      />
    );
  }
  if (filtered) {
    return (
      <HistoryEmpty
        title={`조건에 맞는 ${noun}이 없어요`}
        description={conditions}
        action={{ label: '전체 보기', href: resetHref }}
      />
    );
  }
  return (
    // 제목과 '견적 받기'로 충분해 설명 줄은 두지 않는다 (S15P31D110-380)
    <HistoryEmpty
      title={emptyTitle}
      action={{ label: '견적 받기', href: '/quote/new', primary: true }}
    />
  );
}

/** 목록을 받은 뒤 화면 읽기 프로그램에 읽을 건수 (예: '주문 5건'). 상태를 바꾸면 목록이 바로 바뀌어 결과를 알려 준다 */
export function listCountMessage(noun: string, total: number) {
  return `${noun} ${total.toLocaleString('ko-KR')}건`;
}
