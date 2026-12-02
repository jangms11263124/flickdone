import type { ReactNode } from 'react';

type PageHeaderProps = {
  /** 화면 제목 (예: 견적 검토) */
  title: string;
  /** 제목 옆 한 줄 요약 (예: 대기 5건 · 회신 기한 지난 건 1) */
  meta?: ReactNode;
  /** 오른쪽 버튼 자리 (예: 운영자 초대) */
  actions?: ReactNode;
};

/**
 * 백오피스 화면 머리 (09 ~ 13, Figma 백오피스 TopBar). 제목과 지금 상태 요약만 둔다.
 * 계정 · 역할은 사이드바 계정 영역에 있어 여기에 두지 않는다
 */
export function PageHeader({
  title,
  meta,
  actions,
}: Readonly<PageHeaderProps>) {
  return (
    <header className="flex min-h-16 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-card px-4 py-3 md:px-8">
      <h1 className="text-title font-bold text-foreground">{title}</h1>
      {meta && <p className="text-label text-muted-foreground">{meta}</p>}
      {actions && (
        <div className="ml-auto flex items-center gap-2">{actions}</div>
      )}
    </header>
  );
}
