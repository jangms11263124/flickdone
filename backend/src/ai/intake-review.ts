import type { Proposal } from './intake.types';

/**
 * 현재 사양서로 성공한 해석(INTERPRET, 그 사양서를 넘기고 결과가 형식에 맞음)이 있는지.
 * 견적 받기는 없으면 키워드 검토로 보내고(api.md 5장 판정표), 접수 응답은 specFile.interpreted로 알린다
 */
export const specInterpreted = (
  interpretLogs: readonly {
    inputFileId: string | null;
    schemaValid: boolean | null;
  }[],
  specFileId: string,
) =>
  interpretLogs.some(
    (log) => log.inputFileId === specFileId && log.schemaValid === true,
  );

export function shouldReviewIntake(input: {
  alreadyNeedsReview: boolean;
  specUnreviewed: boolean;
  // 사양서 치수와 올린 파일 크기가 다름(F1-04). 회차와 상관없이 검토
  specDimensionMismatch?: boolean;
  round: number;
  maxRounds: number;
  proposal: Proposal;
  manualInputRequired: boolean;
  stale: boolean;
}): boolean {
  const { proposal } = input;
  const unresolved =
    input.manualInputRequired ||
    input.stale ||
    proposal.missing.length > 0 ||
    proposal.conflicts.length > 0 ||
    proposal.questions.length > 0 ||
    proposal.unboundCandidates.length > 0;
  return (
    input.alreadyNeedsReview ||
    input.specUnreviewed ||
    input.specDimensionMismatch === true ||
    proposal.flaggedKeywords.length > 0 ||
    (input.round >= input.maxRounds && unresolved)
  );
}
