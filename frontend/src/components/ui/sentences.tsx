import { Fragment } from 'react';

/**
 * 문장마다 줄을 바꾼다. 두 문장을 한 줄로 이어 쓰지 않는다 (docs/screens.md 2장).
 * 화면 읽기 · 복사에서는 띄어 쓴 한 글로 이어지게 줄바꿈 앞에 공백을 남긴다.
 * `<span>` 하나로 감싸 내보내므로 아이콘 옆(flex) 칸에 그대로 넣어도 된다. 글이 비면 아무것도 그리지 않는다
 */
function Sentences({ text }: Readonly<{ text: string }>) {
  const sentences = splitSentences(text);
  if (sentences.length === 0) return null;

  // 같은 문장이 두 번 나와도 key가 겹치지 않게 몇 번째인지 붙인다
  const seen = new Map<string, number>();
  return (
    <span className="min-w-0">
      {sentences.map((sentence, index) => {
        const count = (seen.get(sentence) ?? 0) + 1;
        seen.set(sentence, count);
        return (
          <Fragment key={`${sentence}#${count}`}>
            {index > 0 && (
              <>
                {' '}
                <br />
              </>
            )}
            {sentence}
          </Fragment>
        );
      })}
    </span>
  );
}

/**
 * 문장 끝(. ? !) 뒤 공백과 글 안의 줄바꿈에서 나눈다. 숫자 뒤 마침표(날짜 '2026. 11. 14.')에서는 나누지 않는다.
 * Safari 16.3 이하는 정규식 lookbehind를 읽지 못해 화면 전체가 멈추므로 쓰지 않는다
 */
function splitSentences(text: string): string[] {
  return text
    .trim()
    .replace(/(\D[.?!])\s+/g, '$1\n')
    .split('\n')
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

export { Sentences };
