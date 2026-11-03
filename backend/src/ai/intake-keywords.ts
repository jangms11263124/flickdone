import type { IntakeInput } from './intake.types';

export function findKeywords(input: IntakeInput): string[] {
  const text = [
    input.text,
    ...input.history.map((entry) => entry.answer),
    ...(input.keywordTexts ?? []),
    ...(input.specPages ?? []).map((page) => page.text),
  ]
    .join('\n')
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/\s+/g, '');
  return [
    ...new Set([...input.keywords.caution, ...input.keywords.prohibited]),
  ].filter((keyword) => {
    const key = keyword
      .normalize('NFKC')
      .toLocaleLowerCase()
      .replace(/\s+/g, '');
    return key.length > 0 && text.includes(key);
  });
}
