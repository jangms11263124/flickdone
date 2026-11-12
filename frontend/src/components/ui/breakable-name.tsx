import { Fragment } from 'react';

/**
 * 띄어쓰기 없는 파일 이름이 낱말 중간(moun|t_bracket)에서 끊기지 않게 _ · - · . 뒤에 줄바꿈 자리(<wbr>)를 둔다 (docs/ui-rules.md 4.5).
 * 그 자리로도 안 들어가는 긴 조각은 감싼 칸의 overflow-wrap으로 끊는다.
 * 크롬은 <wbr>마다 이름에 띄어쓰기를 넣어(phone_ holder_) 제목 · 구역 이름이 달라지므로,
 * 화면 읽기 프로그램에는 숨긴 전체 이름을 한 번 읽히고 보이는 조각은 숨긴다(MiddleTruncate와 같은 방식).
 * 숨긴 이름은 고를 수 없게 해 끌어 복사해도 이름이 한 번만 붙는다(<wbr>는 복사되지 않는다)
 */
export function BreakableName({ name }: Readonly<{ name: string }>) {
  // 뒤를 보는 정규식(?<=)은 iOS 16.3 이하 사파리에서 문법 오류라 쓰지 않는다
  const parts = name.match(/[^_\-.]*[_\-.]|[^_\-.]+$/g) ?? [name];
  return (
    <>
      <span className="sr-only select-none">{name}</span>
      <span aria-hidden="true">
        {parts.map((part, index) => (
          // 이름 조각은 바뀌지 않는 목록이라 순서를 key로 쓴다
          <Fragment key={index}>
            {index > 0 && <wbr />}
            {part}
          </Fragment>
        ))}
      </span>
    </>
  );
}
