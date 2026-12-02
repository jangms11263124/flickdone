import { Fragment } from 'react';

const BREAK_AFTER = new Set(['_', '-', '.']);

/**
 * 띄어쓰기 없는 파일 이름이 낱말 중간(moun|t_bracket)에서 끊기지 않게 _ · - · . 뒤에 줄바꿈 자리(<wbr>)를 둔다 (docs/ui-rules.md 4.5).
 * 그 자리로도 안 들어가는 긴 조각은 감싼 칸의 overflow-wrap으로 끊는다.
 * 크롬은 <wbr>마다 이름에 띄어쓰기를 넣어(phone_ holder_) 제목 · 구역 이름이 달라지므로,
 * 화면 읽기 프로그램에는 숨긴 전체 이름을 한 번 읽히고 보이는 조각은 숨긴다(MiddleTruncate와 같은 방식).
 * 숨긴 이름은 고를 수 없게 해 끌어 복사해도 이름이 한 번만 붙는다(<wbr>는 복사되지 않는다)
 */
export function BreakableName({ name }: Readonly<{ name: string }>) {
  const parts = splitAfterSeparators(name);
  return (
    <>
      <span className="sr-only select-none">{name}</span>
      <span aria-hidden="true">
        {parts.map(({ text, start }) => (
          // 조각이 시작하는 자리는 이름 안에서 겹치지 않아 key로 쓴다
          <Fragment key={start}>
            {start > 0 && <wbr />}
            {text}
          </Fragment>
        ))}
      </span>
    </>
  );
}

/**
 * _ · - · . 바로 뒤에서 나눈다(phone_holder → phone_ | holder). 나눌 곳이 없으면 이름 하나를 돌려준다.
 * 뒤를 보는 정규식(?<=)은 iOS 16.3 이하 사파리에서 문법 오류라, 정규식 없이 한 글자씩 본다
 */
function splitAfterSeparators(name: string): { text: string; start: number }[] {
  const parts: { text: string; start: number }[] = [];
  let start = 0;
  for (let index = 0; index < name.length; index += 1) {
    if (BREAK_AFTER.has(name.charAt(index))) {
      parts.push({ text: name.slice(start, index + 1), start });
      start = index + 1;
    }
  }
  if (start < name.length || parts.length === 0) {
    parts.push({ text: name.slice(start), start });
  }
  return parts;
}
