import type { Proposal } from './intake.types';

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
