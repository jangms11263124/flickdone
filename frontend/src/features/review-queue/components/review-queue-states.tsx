import { Inbox, LoaderCircle, TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { Button, buttonVariants } from '@/components/ui/button';
import type { ReviewErrorKind } from '../utils/review-error';

export function ReviewLoading({ label }: Readonly<{ label: string }>) {
  return (
    <output className="flex min-h-52 items-center justify-center gap-2 p-6 text-label text-muted-foreground">
      <LoaderCircle aria-hidden="true" className="size-5 animate-spin" />
      {label}
    </output>
  );
}

/**
 * 조회 실패 안내. 오류 종류마다 할 수 있는 일이 달라 버튼도 다르다.
 * - forbidden: 다시 불러와도 같아서 버튼 없이 안내만 한다.
 * - notFound(상세): 없는 건이라 다시 불러오지 않고 선택을 해제해 목록으로 돌아간다.
 * - unauthorized·failed: 다시 불러오기. 로그인이 끝난 상태면 다시 불러오는 순간 로그인 화면으로 이동한다.
 */
export function ReviewLoadError({
  message,
  kind = 'failed',
  retry,
  clearHref,
}: Readonly<{
  /** 'failed'일 때 보이는 문구 (예: 검토 목록을 불러오지 못했어요) */
  message: string;
  kind?: ReviewErrorKind;
  retry: () => void;
  /** notFound에서 돌아갈 주소(선택 해제). 없으면 notFound도 다시 불러오기로 안내한다 */
  clearHref?: string;
}>) {
  const notFound = kind === 'notFound' && clearHref !== undefined;
  const text = notFound
    ? '검토 건을 찾을 수 없어요. 삭제됐거나 주소가 잘못됐을 수 있어요.'
    : loadErrorText(kind, message);
  return (
    <div className="grid min-h-52 justify-items-center content-center gap-4 p-6 text-center">
      <p role="alert" className="flex items-center gap-2 text-body text-danger">
        <TriangleAlert className="size-5 shrink-0" aria-hidden="true" />
        {text}
      </p>
      {notFound ? (
        <Link
          href={clearHref}
          scroll={false}
          className={buttonVariants({ variant: 'secondary' })}
        >
          선택 해제
        </Link>
      ) : (
        kind !== 'forbidden' && <Button onClick={retry}>다시 불러오기</Button>
      )}
    </div>
  );
}

/** notFound가 아닐 때 오류 종류별 안내 문구 */
function loadErrorText(kind: ReviewErrorKind, message: string) {
  if (kind === 'forbidden')
    return '이 화면을 볼 권한이 없어요. 운영자 또는 관리자 계정으로 로그인해주세요.';
  if (kind === 'unauthorized')
    return '로그인이 만료됐어요. 다시 로그인해주세요.';
  return message;
}

/** 다시 조회가 실패해 앞서 받은 내용을 계속 보여 주는 중임을 알린다. 화면은 지우지 않는다 */
export function ReviewStaleNotice({
  retry,
  refreshing,
}: Readonly<{
  retry: () => void;
  refreshing: boolean;
}>) {
  return (
    <output className="flex flex-wrap items-center justify-between gap-2 rounded-field bg-warning-bg px-3 py-2 text-label text-warning">
      <span className="flex items-center gap-2">
        <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
        최신 상태를 확인하지 못했어요. 아래 내용은 이전에 불러온 거예요.
      </span>
      <Button
        size="sm"
        variant="secondary"
        onClick={retry}
        disabled={refreshing}
      >
        다시 확인
      </Button>
    </output>
  );
}

export function ReviewEmpty({
  title,
  description,
}: Readonly<{
  title: string;
  description: string;
}>) {
  return (
    <output className="grid min-h-52 justify-items-center content-center gap-2 p-6 text-center">
      <Inbox aria-hidden="true" className="mb-2 size-8 text-muted-foreground" />
      <span className="block text-body font-semibold">{title}</span>
      <span className="block text-label text-muted-foreground">
        {description}
      </span>
    </output>
  );
}
