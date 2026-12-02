import axe, { type AxeResults, type Result } from 'axe-core';

/** WCAG 2.1 A · AA와 best-practice (ui-rules 10.5와 같은 기준) */
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];

/**
 * jsdom은 배치를 계산하지 못해 아래 규칙은 결과가 틀리거나 아무것도 못 잰다. 코드 · 토큰 계산으로 따로 본다(ui-rules 10.3).
 * - color-contrast: 글자색 · 바탕색 대비
 * - scrollable-region-focusable · target-size: 스크롤 영역과 누르는 영역은 배치가 있어야 안다
 * - region: 화면 조각(컴포넌트)만 그리므로 landmark 안에 있는지는 의미가 없다
 * - document-title · html-has-lang: 문서 껍데기 규칙이다. 컴포넌트만 그리는 jsdom에는 없지만 실제 앱은
 *   `app/layout.tsx`의 `<html lang="ko">`와 화면마다의 `metadata.title`로 갖춘다
 */
const SKIPPED_RULES = [
  'color-contrast',
  'scrollable-region-focusable',
  'target-size',
  'region',
  'document-title',
  'html-has-lang',
];

const describeViolation = (violation: Result) =>
  [
    `${violation.id} (${violation.impact ?? 'n/a'}): ${violation.help}`,
    ...violation.nodes.map(
      (node) =>
        `  - ${node.target.join(' ')}\n    ${node.html.slice(0, 160)}\n    ${node.failureSummary?.replaceAll('\n', ' ') ?? ''}`,
    ),
  ].join('\n');

/** 지금 DOM(기본은 문서 전체. 대화상자는 포털이라 body)을 axe로 점검해 위반을 돌려준다 */
export async function axeViolations(
  context: Element | Document = document,
): Promise<Result[]> {
  const results: AxeResults = await axe.run(context, {
    runOnly: { type: 'tag', values: TAGS },
    rules: Object.fromEntries(
      SKIPPED_RULES.map((id) => [id, { enabled: false }]),
    ),
  });
  return results.violations;
}

/** 위반이 없어야 한다. 있으면 규칙 · 요소 · 이유를 담아 실패한다 */
export async function expectNoAxeViolations(
  context: Element | Document = document,
) {
  const violations = await axeViolations(context);
  if (violations.length > 0) {
    throw new Error(
      `접근성 위반 ${violations.length}종:\n${violations.map(describeViolation).join('\n')}`,
    );
  }
}
