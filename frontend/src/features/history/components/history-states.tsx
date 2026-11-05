import Link from 'next/link';
import { Button, buttonVariants } from '@/components/ui/button';

/** 목록을 불러오는 중 (보이는 문구). 화면 읽기 프로그램에는 HistoryStatus가 읽어 준다 */
export function HistoryLoading({ label }: { label: string }) {
  return (
    <p aria-hidden="true" className="py-12 text-body text-muted-foreground">
      {label}
    </p>
  );
}

/** 처음부터 있는 상태 영역. 새로 끼워 넣은 영역은 바뀐 문구를 읽지 않을 수 있어 목록 위에 늘 둔다 */
export function HistoryStatus({ message }: { message: string }) {
  return (
    <p role="status" className="sr-only">
      {message}
    </p>
  );
}

/**
 * 목록 자리를 대신하는 안내(빈 목록 · 불러오기 실패): 05 견적서 불러오기 실패(quote-load-error.tsx)처럼
 * 상자 없이 여백만 두고 가운데에 제목 · 설명 · 버튼을 둔다 (docs/ui-rules.md 3.4).
 * 글자 크기 · 간격은 08이 쓰던 값 그대로다(제목 위 아이콘을 둘지는 정하지 않음, 9.3)
 */
const NOTICE = 'grid justify-items-center gap-2 px-4 py-12 text-center';

/**
 * 목록을 불러오지 못함. 같은 조건으로 다시 부른다. 빈 목록 안내와 같은 모양으로 두고
 * 할 일이 다시 시도 하나뿐이라 꽉 찬 파랑으로 둔다 (화면 전체 실패, docs/ui-rules.md 2.1 · 2.3. 05 견적서 불러오기 실패와 같은 문구)
 */
export function HistoryLoadError({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <div role="alert" className={NOTICE}>
      <p className="text-title font-semibold">{message}</p>
      <p className="text-body text-muted-foreground">
        잠시 후 다시 시도해주세요
      </p>
      <Button variant="primary" onClick={onRetry} className="mt-2">
        다시 시도
      </Button>
    </div>
  );
}

/** 빈 목록: 무엇이 비었는지와 다음에 할 일 하나 (와이어프레임 14 C. 빈 상태) */
export function HistoryEmpty({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  /** primary: 처음 쓰는 고객의 다음 할 일(견적 받기). 조건 초기화 · 첫 쪽으로는 기본 버튼 */
  action: { label: string; href: string; primary?: boolean };
}) {
  return (
    <div className={NOTICE}>
      <p className="text-title font-semibold">{title}</p>
      {description && (
        <p className="text-body text-muted-foreground">{description}</p>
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
 * 조건을 걸었으면 조건 초기화, 아니면 처음 쓰는 고객이라 견적 받기 (와이어프레임 14 C. 빈 상태 · 검색 결과 없음)
 */
export function HistoryNoResults({
  noun,
  emptyTitle,
  page,
  total,
  filtered,
  resetHref,
  firstPageHref,
}: {
  /** '주문' · '견적' */
  noun: string;
  /** 아직 하나도 없을 때 제목 */
  emptyTitle: string;
  page: number;
  total: number;
  filtered: boolean;
  resetHref: string;
  firstPageHref: string;
}) {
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
        action={{ label: '필터 초기화', href: resetHref }}
      />
    );
  }
  return (
    <HistoryEmpty
      title={emptyTitle}
      description="3D 파일을 올리면 바로 자동 견적을 받아요"
      action={{ label: '견적 받기', href: '/quote/new', primary: true }}
    />
  );
}
