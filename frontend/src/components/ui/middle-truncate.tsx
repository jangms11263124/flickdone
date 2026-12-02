import { cn } from '@/lib/utils';

// 길 때 줄이지 않고 남기는 끝 글자 수. 확장자와 끝의 판 표시(rev12_final 등)가 보이게
const TAIL = 10;

/**
 * 긴 이름은 가운데를 줄여 끝(확장자)을 남긴다: housing_top_ve…final.obj.
 * 끝을 자르면 v12 · v13처럼 끝만 다른 파일이 같아 보이기 때문.
 * 화면 읽기 프로그램은 숨긴 전체 이름을 한 번 읽고, 마우스를 올리면 전체 이름이 보인다
 */
export function MiddleTruncate({
  text,
  className,
  ellipsis = 'middle',
}: Readonly<{
  text: string;
  className?: string;
  ellipsis?: 'middle' | 'end';
}>) {
  // macOS가 보내는 풀어쓴(NFD) 한글 · 이모지가 두 칸에 나뉘어 깨지지 않게 모아 쓴 뒤 글자 단위로 자른다
  const full = text.normalize('NFC');
  const chars = Array.from(full);
  if (ellipsis === 'end' || chars.length <= TAIL) {
    return (
      <span title={full} className={cn('block min-w-0 truncate', className)}>
        {full}
      </span>
    );
  }
  const head = chars.slice(0, -TAIL).join('');
  const tail = chars.slice(-TAIL).join('');
  return (
    <span className={cn('block min-w-0', className)}>
      <span className="sr-only">{full}</span>
      <span aria-hidden="true" title={full} className="flex min-w-0">
        <span className="truncate whitespace-pre">{head}</span>
        <span className="shrink-0 whitespace-pre">{tail}</span>
      </span>
    </span>
  );
}
