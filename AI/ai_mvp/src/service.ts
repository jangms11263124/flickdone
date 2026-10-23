import { randomUUID } from 'node:crypto';
import { policy } from './assets.js';
import {
  AppError,
  CONTRACT_VERSION,
  PROMPT_VERSION,
  SPEC_PROMPT_VERSION,
  emptyOptions,
  type Draft,
  type Extraction,
  type RawItem,
  type FileRef,
  type Interpretation,
  type ModelProvider,
  type Options,
  type Question,
  type SpecImage,
  type SpecPage,
  type Suggestion,
  type UnboundCandidate,
} from './contracts.js';
import { holdConflictingOptions } from './proposal-conflicts.js';
import {
  getMaterial,
  optionErrors,
  parseExtraction,
  parseSpec,
  validDate,
} from './validation.js';
import { Store } from './store.js';
export class IntakeService {
  readonly store: Store;
  readonly provider: ModelProvider;
  private readonly busy = new Set<string>();
  constructor(store: Store, provider: ModelProvider) {
    this.store = store;
    this.provider = provider;
  }
  create(
    files: FileRef[],
    referenceDateTime = new Date().toISOString(),
  ): Draft {
    if (
      files.length > 99 ||
      new Set(files.map((f) => f.fileId)).size !== files.length ||
      files.some(
        (f) => !f.fileId || !f.fileName || !['MM', 'INCH'].includes(f.unit),
      )
    ) {
      throw new AppError(
        400,
        'VALIDATION_FAILED',
        '연결 파일은 최대 99개이며 고유한 파일 참조가 필요합니다.',
      );
    }
    if (!Number.isFinite(new Date(referenceDateTime).getTime()))
      throw new AppError(400, 'VALIDATION_FAILED', '기준 시각을 확인해주세요.');
    const day = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Seoul',
      year: '2-digit',
      month: '2-digit',
      day: '2-digit',
    })
      .format(new Date())
      .replace(/\D/g, '');
    const draft: Draft = {
      quoteNo: this.store.nextNo(day),
      draftVersion: 1,
      status: 'DRAFT',
      requestText: '',
      referenceDateTime,
      timeZone: 'Asia/Seoul',
      policyVersion: policy.policy_version,
      requestedDueDate: null,
      files,
      items: files.map((f, index) => ({
        itemNo: index + 1,
        fileId: f.fileId,
        ...emptyOptions(),
      })),
      nextItemNo: files.length + 1,
      clarificationRounds: 0,
      failedRounds: 0,
      reviewReasons: [],
      intakeStatus: 'NEEDS_INPUT',
      questions: [],
      issues: [],
      conflicts: [],
      unboundCandidates: [],
      pending: null,
      messages: [],
      specFileId: null,
      specPages: [],
    };
    this.store.insert(draft);
    return draft;
  }
  async interpret(
    quoteNo: string,
    baseVersion: number,
    text: string,
    answerQuestionIds: string[] = [],
  ): Promise<Draft> {
    if (!text.trim() || text.length > 16000)
      throw new AppError(
        400,
        'VALIDATION_FAILED',
        '요청문은 1~16,000자여야 합니다.',
      );
    if (this.busy.has(quoteNo))
      throw new AppError(
        409,
        'INTERPRET_IN_PROGRESS',
        '이 견적을 해석하고 있습니다.',
      );
    const draft = this.current(quoteNo, baseVersion);
    if (
      answerQuestionIds.some(
        (id) => !draft.questions.some((q) => q.questionId === id),
      )
    )
      throw new AppError(
        400,
        'UNKNOWN_QUESTION',
        '현재 초안의 질문에 답해주세요.',
      );
    const isFollowup = draft.questions.length > 0;
    if (isFollowup && draft.clarificationRounds >= 2)
      throw new AppError(
        409,
        'CLARIFICATION_LIMIT',
        '두 차례 확인했습니다. 직접 입력하거나 운영자 검토를 요청해주세요.',
      );
    if (isFollowup) draft.clarificationRounds++;
    draft.requestText ||= text;
    this.busy.add(quoteNo);
    try {
      const result = await this.extractWithRetry(draft, text);
      // AI calls do not hold a DB transaction. Recheck the draft before saving.
      this.current(quoteNo, baseVersion);
      draft.messages.push({
        role: 'customer',
        text,
        at: new Date().toISOString(),
      });
      this.recordInterpretation(draft, result, isFollowup);
      return this.store.save(draft, baseVersion, 'INTERPRET_SUGGESTION');
    } finally {
      this.busy.delete(quoteNo);
    }
  }
  apply(quoteNo: string, baseVersion: number, interpretationId: string): Draft {
    const draft = this.current(quoteNo, baseVersion);
    const result = this.currentSuggestion(draft, baseVersion, interpretationId);
    const itemNumbers = new Map<string, number>();
    for (const suggestion of result.itemSuggestions) {
      if (suggestion.fileId === null) continue;
      let item =
        suggestion.itemNo === null
          ? null
          : draft.items.find((i) => i.itemNo === suggestion.itemNo);
      if (!item) item = this.createSuggestedItem(draft, suggestion.fileId);
      const next = { ...item, ...suggestion.fields };
      const errors = optionErrors(next);
      if (errors.length)
        throw new AppError(400, 'OPTIONS_INVALID', errors.join(' '));
      if (next.materialCode && next.layerHeightMm === null)
        next.layerHeightMm = 0.1;
      Object.assign(item, next);
      itemNumbers.set(suggestion.lineRef, item.itemNo);
    }
    const bindTarget = <
      T extends {
        itemNo: number | null;
        lineRef?: string | null;
        candidateId?: string;
      },
    >(
      target: T,
    ): T => ({
      ...target,
      itemNo:
        target.itemNo ??
        (!target.candidateId && target.lineRef
          ? itemNumbers.get(target.lineRef)
          : undefined) ??
        null,
    });
    draft.questions = result.questions.map(bindTarget);
    draft.issues = result.issues.map(bindTarget);
    draft.conflicts = result.conflicts.map(bindTarget);
    this.includeCandidateTargets(draft);
    if ('requestedDueDate' in result.commonSuggestion)
      draft.requestedDueDate = result.commonSuggestion.requestedDueDate ?? null;
    draft.pending = null;
    this.refresh(draft);
    return this.store.save(draft, baseVersion, 'CUSTOMER_ACCEPT_SUGGESTION');
  }
  /** The file and optional existing item are explicitly chosen by the customer. */
  bindCandidate(
    quoteNo: string,
    baseVersion: number,
    candidateId: string,
    file: FileRef,
    targetItemNo?: number,
  ): Draft {
    const draft = this.current(quoteNo, baseVersion);
    if (draft.pending)
      throw new AppError(
        409,
        'ACCEPT_SUGGESTION_FIRST',
        '먼저 제안을 폼에 반영해주세요.',
      );
    const candidate = draft.unboundCandidates.find(
      (entry) => entry.candidateId === candidateId,
    );
    if (!candidate)
      throw new AppError(404, 'NOT_FOUND', '임시 후보를 찾을 수 없습니다.');
    const { attached, item: target } = this.candidateTarget(
      draft,
      file,
      targetItemNo,
    );
    let item = target;
    const next = { ...(item ?? emptyOptions()), ...candidate.fields };
    const errors = optionErrors(next);
    if (errors.length)
      throw new AppError(400, 'OPTIONS_INVALID', errors.join(' '));
    if (!attached && draft.files.length >= 99)
      throw new AppError(400, 'ITEM_LIMIT', '연결 파일은 최대 99개입니다.');
    if (!item) {
      if (draft.nextItemNo > 99)
        throw new AppError(
          400,
          'ITEM_LIMIT',
          '품목 번호는 99까지 사용할 수 있습니다.',
        );
      item = {
        itemNo: draft.nextItemNo++,
        fileId: file.fileId,
        ...emptyOptions(),
      };
      draft.items.push(item);
    }
    if (!attached) draft.files.push(file);
    if (next.materialCode && next.layerHeightMm === null)
      next.layerHeightMm = 0.1;
    Object.assign(item, next);
    draft.unboundCandidates = draft.unboundCandidates.filter(
      (entry) => entry.candidateId !== candidateId,
    );
    draft.questions = draft.questions.filter(
      (entry) => entry.candidateId !== candidateId,
    );
    draft.issues = draft.issues.filter(
      (entry) => entry.candidateId !== candidateId,
    );
    draft.conflicts = draft.conflicts.filter(
      (entry) => entry.candidateId !== candidateId,
    );
    draft.conflicts.push(
      ...candidate.conflicts.map((entry) => ({
        ...entry,
        itemNo: item.itemNo,
      })),
    );
    for (const question of candidate.questions.filter(
      (entry) => entry.field !== 'item',
    ))
      draft.questions.push({ ...question, itemNo: item.itemNo });
    for (const issue of candidate.issues.filter(
      (entry) => entry.field !== 'item',
    ))
      draft.issues.push({ ...issue, itemNo: item.itemNo });
    this.refresh(draft);
    return this.store.save(draft, baseVersion, 'CUSTOMER_BIND_CANDIDATE');
  }
  resolveConflict(
    quoteNo: string,
    baseVersion: number,
    conflictId: string,
    optionId: string,
  ): Draft {
    const draft = this.current(quoteNo, baseVersion);
    const conflict = draft.conflicts.find(
      (entry) => entry.conflictId === conflictId,
    );
    const option = conflict?.options.find(
      (entry) => entry.optionId === optionId,
    );
    if (!conflict || !option)
      throw new AppError(
        400,
        'OPTION_INVALID',
        '서버가 제시한 충돌 대안을 선택해주세요.',
      );
    const candidate = draft.unboundCandidates.find(
      (entry) => entry.candidateId === conflict.candidateId,
    );
    const proposal = draft.pending?.itemSuggestions.find(
      (entry) =>
        entry.lineRef === conflict.lineRef &&
        entry.candidateId === conflict.candidateId,
    );
    const item = draft.items.find((entry) => entry.itemNo === conflict.itemNo);
    const next = {
      ...(item ?? emptyOptions()),
      ...(proposal?.fields ?? candidate?.fields),
      ...option.fields,
    };
    const errors = optionErrors(next);
    if (errors.length)
      throw new AppError(400, 'OPTIONS_INVALID', errors.join(' '));
    if (draft.pending && proposal) {
      Object.assign(proposal.fields, option.fields);
      draft.pending.questions = draft.pending.questions.filter(
        (entry) => entry.conflictId !== conflictId,
      );
      draft.pending.issues = draft.pending.issues.filter(
        (entry) => entry.conflictId !== conflictId,
      );
      draft.pending.conflicts = draft.pending.conflicts.filter(
        (entry) => entry.conflictId !== conflictId,
      );
      draft.pending.baseDraftVersion = baseVersion;
    } else if (candidate) Object.assign(candidate.fields, option.fields);
    else if (item) Object.assign(item, next);
    else
      throw new AppError(409, 'SUGGESTION_STALE', '최신 제안을 확인해주세요.');
    if (candidate) {
      Object.assign(candidate.fields, option.fields);
      candidate.questions = candidate.questions.filter(
        (entry) => entry.conflictId !== conflictId,
      );
      candidate.issues = candidate.issues.filter(
        (entry) => entry.conflictId !== conflictId,
      );
      candidate.conflicts = candidate.conflicts.filter(
        (entry) => entry.conflictId !== conflictId,
      );
    }
    draft.questions = draft.questions.filter(
      (entry) => entry.conflictId !== conflictId,
    );
    draft.issues = draft.issues.filter(
      (entry) => entry.conflictId !== conflictId,
    );
    draft.conflicts = draft.conflicts.filter(
      (entry) => entry.conflictId !== conflictId,
    );
    this.refresh(draft);
    if (draft.pending) {
      draft.pending.baseDraftVersion = baseVersion;
      draft.intakeStatus = 'NEEDS_INPUT';
    }
    return this.store.save(
      draft,
      baseVersion,
      'CUSTOMER_CHOOSE_CONFLICT_OPTION',
    );
  }
  patchItem(
    quoteNo: string,
    baseVersion: number,
    itemNo: number,
    patch: Partial<Options>,
  ): Draft {
    const draft = this.current(quoteNo, baseVersion);
    const item = draft.items.find((i) => i.itemNo === itemNo);
    if (!item) throw new AppError(404, 'NOT_FOUND', '품목을 찾을 수 없습니다.');
    if (
      Object.keys(patch).some(
        (k) =>
          ![
            'materialCode',
            'quantity',
            'finishCodes',
            'layerHeightMm',
          ].includes(k),
      )
    )
      throw new AppError(
        400,
        'VALIDATION_FAILED',
        '수정할 수 없는 필드입니다.',
      );
    if (
      'materialCode' in patch &&
      patch.materialCode !== null &&
      typeof patch.materialCode !== 'string'
    )
      throw new AppError(400, 'VALIDATION_FAILED', '재질 코드를 확인해주세요.');
    if (
      'quantity' in patch &&
      patch.quantity !== null &&
      typeof patch.quantity !== 'number'
    )
      throw new AppError(400, 'VALIDATION_FAILED', '수량은 숫자여야 합니다.');
    if (
      'finishCodes' in patch &&
      (!Array.isArray(patch.finishCodes) ||
        patch.finishCodes.some((v) => typeof v !== 'string'))
    )
      throw new AppError(
        400,
        'VALIDATION_FAILED',
        '후공정 목록을 확인해주세요.',
      );
    if (
      'layerHeightMm' in patch &&
      patch.layerHeightMm !== null &&
      typeof patch.layerHeightMm !== 'number'
    )
      throw new AppError(
        400,
        'VALIDATION_FAILED',
        '레이어 두께는 숫자여야 합니다.',
      );
    const next = { ...item, ...patch };
    const errors = optionErrors(next);
    if (errors.length)
      throw new AppError(400, 'OPTIONS_INVALID', errors.join(' '));
    if (next.materialCode && next.layerHeightMm === null)
      next.layerHeightMm = 0.1;
    Object.assign(item, next);
    this.discardPending(draft);
    const resolved = new Set(
      draft.conflicts
        .filter(
          (entry) =>
            entry.itemNo === itemNo &&
            ['materialCode', 'finishCodes', 'layerHeightMm'].some(
              (key) => key in patch,
            ),
        )
        .map((entry) => entry.conflictId),
    );
    draft.conflicts = draft.conflicts.filter(
      (entry) => !resolved.has(entry.conflictId),
    );
    // Resolve only this item's explicit fields. Never erase unrelated due/spec conflicts.
    const changed: Record<string, string> = {
      materialCode: 'material',
      quantity: 'quantity',
      finishCodes: 'finishes',
      layerHeightMm: 'layer_height_mm',
    };
    draft.questions = draft.questions.filter(
      (q) =>
        !(
          (q.conflictId && resolved.has(q.conflictId)) ||
          (q.itemNo === itemNo &&
            Object.keys(patch).some((k) => changed[k] === q.field))
        ),
    );
    draft.issues = draft.issues.filter(
      (issue) =>
        !(
          (issue.conflictId && resolved.has(issue.conflictId)) ||
          (issue.itemNo === itemNo &&
            Object.keys(patch).some((k) => changed[k] === issue.field))
        ),
    );
    this.refresh(draft);
    return this.store.save(draft, baseVersion, 'CUSTOMER_MANUAL_EDIT');
  }
  addItem(quoteNo: string, baseVersion: number, fileId: string): Draft {
    const draft = this.current(quoteNo, baseVersion);
    if (!draft.files.some((f) => f.fileId === fileId))
      throw new AppError(
        400,
        'FILE_NOT_ATTACHED',
        '연결된 파일을 선택해주세요.',
      );
    if (draft.nextItemNo > 99)
      throw new AppError(
        400,
        'ITEM_LIMIT',
        '품목 번호는 99까지 사용할 수 있습니다.',
      );
    draft.items.push({ itemNo: draft.nextItemNo++, fileId, ...emptyOptions() });
    this.discardPending(draft);
    this.refresh(draft);
    return this.store.save(draft, baseVersion, 'CUSTOMER_ADD_ITEM');
  }
  removeItem(quoteNo: string, baseVersion: number, itemNo: number): Draft {
    const draft = this.current(quoteNo, baseVersion);
    if (!draft.items.some((i) => i.itemNo === itemNo))
      throw new AppError(404, 'NOT_FOUND', '품목을 찾을 수 없습니다.');
    draft.items = draft.items.filter((i) => i.itemNo !== itemNo);
    draft.questions = draft.questions.filter((q) => q.itemNo !== itemNo);
    draft.issues = draft.issues.filter((issue) => issue.itemNo !== itemNo);
    draft.conflicts = draft.conflicts.filter(
      (entry) => entry.itemNo !== itemNo,
    );
    this.discardPending(draft);
    this.refresh(draft);
    return this.store.save(draft, baseVersion, 'CUSTOMER_REMOVE_ITEM');
  }
  patchDue(quoteNo: string, baseVersion: number, due: string | null): Draft {
    const draft = this.current(quoteNo, baseVersion);
    if (due !== null && (!validDate(due) || due < this.referenceDate(draft)))
      throw new AppError(
        400,
        'VALIDATION_FAILED',
        '희망 납기는 기준일 이후의 유효한 날짜여야 합니다.',
      );
    draft.requestedDueDate = due;
    draft.questions = draft.questions.filter((q) => q.field !== 'due');
    draft.issues = draft.issues.filter((issue) => issue.field !== 'due');
    this.discardPending(draft);
    this.refresh(draft);
    return this.store.save(draft, baseVersion, 'CUSTOMER_DUE_EDIT');
  }
  async readSpec(
    quoteNo: string,
    baseVersion: number,
    specFileId: string,
    images: SpecImage[],
  ): Promise<Draft> {
    const draft = this.current(quoteNo, baseVersion);
    if (!images.length || images.length > 8)
      throw new AppError(
        400,
        'SPEC_PAGE_LIMIT',
        '사양서는 한 번에 최대 8쪽을 확인합니다.',
      );
    let pages: SpecPage[] = [];
    let validationErrors: string[] = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      const started = performance.now();
      let output = '';
      let model = 'unavailable';
      let valid = false;
      let errorCode: string | undefined;
      try {
        const result = await this.provider.readSpec(images, validationErrors);
        output = result.rawModelOutput ?? result.rawOutput;
        model = result.model;
        pages = parseSpec(
          result.rawOutput,
          images.map((i) => i.page),
        );
        valid = true;
      } catch (error) {
        errorCode = error instanceof AppError ? error.code : 'SPEC_UNREADABLE';
        validationErrors = [
          error instanceof AppError
            ? error.message
            : '사양서 전체 글을 읽을 수 없습니다.',
        ];
      }
      this.store.log({
        quoteNo,
        kind: 'SPEC_READ',
        round: 0,
        attempt: attempt + 1,
        promptVersion: SPEC_PROMPT_VERSION,
        model,
        latencyMs: Math.round(performance.now() - started),
        inputText: `[사양서 ${images.length}쪽, 이미지/URL 로그 제외]`,
        output,
        valid,
        error: errorCode,
      });
      if (valid || errorCode === 'MODEL_DISABLED') break;
    }
    this.current(quoteNo, baseVersion);
    draft.specFileId = specFileId;
    draft.specPages = pages;
    this.discardPending(draft);
    if (pages.length)
      draft.reviewReasons = draft.reviewReasons.filter(
        (r) => r !== 'SPEC_UNREVIEWED',
      );
    else this.addReason(draft, 'SPEC_UNREVIEWED');
    this.refresh(draft);
    return this.store.save(draft, baseVersion, 'SPEC_READ');
  }
  private current(quoteNo: string, version: number): Draft {
    const draft = this.store.get(quoteNo);
    if (draft.draftVersion !== version)
      throw new AppError(
        409,
        'DRAFT_VERSION_CHANGED',
        '다른 수정이 반영됐습니다. 최신 초안을 확인해주세요.',
      );
    return draft;
  }
  private referenceDate(draft: Draft): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: draft.timeZone,
    }).format(new Date(draft.referenceDateTime));
  }
  private addReason(draft: Draft, reason: string): void {
    if (!draft.reviewReasons.includes(reason)) draft.reviewReasons.push(reason);
  }
  private refresh(draft: Draft): void {
    this.clearFilledMissing(draft);
    const complete =
      draft.items.length > 0 &&
      draft.items.every((i) => optionErrors(i, false).length === 0);
    draft.intakeStatus =
      complete &&
      draft.questions.length === 0 &&
      draft.conflicts.length === 0 &&
      draft.unboundCandidates.length === 0
        ? 'READY_FOR_ESTIMATE'
        : 'NEEDS_INPUT';
    draft.reviewReasons = draft.reviewReasons.filter(
      (r) => r !== 'QUANTITY_LIMIT',
    );
    if (draft.items.some((i) => (i.quantity ?? 0) >= 100))
      this.addReason(draft, 'QUANTITY_LIMIT');
    if (draft.clarificationRounds >= 2 && !complete)
      this.addReason(draft, 'AI_UNRESOLVED');
  }
  private rememberUnbound(draft: Draft, result: Interpretation): void {
    for (const suggestion of result.itemSuggestions.filter(
      (entry) => entry.fileId === null,
    )) {
      const previous = draft.unboundCandidates.find(
        (entry) => entry.lineRef === suggestion.lineRef,
      );
      const candidateId = previous?.candidateId ?? randomUUID();
      suggestion.candidateId = candidateId;
      const questions = result.questions.filter(
        (entry) => entry.lineRef === suggestion.lineRef,
      );
      const issues = result.issues.filter(
        (entry) => entry.lineRef === suggestion.lineRef,
      );
      const conflicts = result.conflicts.filter(
        (entry) => entry.lineRef === suggestion.lineRef,
      );
      for (const entry of [...questions, ...issues, ...conflicts])
        entry.candidateId = candidateId;
      const candidate: UnboundCandidate = {
        ...suggestion,
        fields: { ...previous?.fields, ...suggestion.fields },
        evidence: [
          ...(previous?.evidence ?? []).filter(
            (old) =>
              !suggestion.evidence.some((next) => next.field === old.field),
          ),
          ...suggestion.evidence,
        ],
        candidateId,
        fileId: null,
        questions,
        issues,
        conflicts,
      };
      draft.unboundCandidates = draft.unboundCandidates.filter(
        (entry) => entry.candidateId !== candidateId,
      );
      draft.unboundCandidates.push(candidate);
    }
  }
  private discardPending(draft: Draft): void {
    const unaccepted = new Set(
      draft.pending?.itemSuggestions
        .filter((entry) => entry.itemNo === null && entry.fileId !== null)
        .map((entry) => entry.lineRef),
    );
    const keep = (entry: {
      itemNo: number | null;
      lineRef?: string | null;
      candidateId?: string;
    }) =>
      entry.itemNo !== null ||
      Boolean(entry.candidateId) ||
      !entry.lineRef ||
      !unaccepted.has(entry.lineRef);
    draft.questions = draft.questions.filter(keep);
    draft.issues = draft.issues.filter(keep);
    draft.conflicts = draft.conflicts.filter(keep);
    draft.pending = null;
  }
  private createSuggestedItem(
    draft: Draft,
    fileId: string,
  ): Draft['items'][number] {
    if (draft.nextItemNo > 99)
      throw new AppError(
        400,
        'ITEM_LIMIT',
        '품목 번호는 99까지 사용할 수 있습니다.',
      );
    const item = {
      itemNo: draft.nextItemNo++,
      fileId: fileId,
      ...emptyOptions(),
    };
    draft.items.push(item);
    return item;
  }
  private currentSuggestion(
    draft: Draft,
    baseVersion: number,
    interpretationId: string,
  ): Interpretation {
    const result = draft.pending;
    if (
      !result ||
      result.contractVersion !== CONTRACT_VERSION ||
      result.interpretationId !== interpretationId ||
      result.baseDraftVersion !== baseVersion - 1
    )
      throw new AppError(409, 'SUGGESTION_STALE', '최신 제안을 확인해주세요.');
    return result;
  }
  private includeCandidateTargets(draft: Draft): void {
    for (const candidate of draft.unboundCandidates) {
      appendMissing(
        draft.questions,
        candidate.questions,
        (left, right) => left.questionId === right.questionId,
      );
      appendMissing(
        draft.issues,
        candidate.issues,
        (left, right) =>
          left.candidateId === right.candidateId &&
          left.field === right.field &&
          left.code === right.code,
      );
      appendMissing(
        draft.conflicts,
        candidate.conflicts,
        (left, right) => left.conflictId === right.conflictId,
      );
    }
  }
  /** A later response does not resolve an accepted option conflict by omission. */
  private retainUnresolvedConflicts(
    draft: Draft,
    result: Interpretation,
  ): void {
    for (const conflict of draft.conflicts) {
      const hasTarget = conflict.candidateId
        ? draft.unboundCandidates.some(
            (candidate) => candidate.candidateId === conflict.candidateId,
          )
        : draft.items.some((item) => item.itemNo === conflict.itemNo);
      const replaced = result.conflicts.some((next) =>
        conflict.candidateId
          ? next.itemNo === null && next.lineRef === conflict.lineRef
          : next.itemNo === conflict.itemNo,
      );
      if (!hasTarget || replaced) continue;
      result.conflicts.push(structuredClone(conflict));
      result.questions.push(
        ...structuredClone(
          draft.questions.filter(
            (question) =>
              question.conflictId === conflict.conflictId &&
              !result.questions.some(
                (next) => next.questionId === question.questionId,
              ),
          ),
        ),
      );
      result.issues.push(
        ...structuredClone(
          draft.issues.filter(
            (issue) =>
              issue.conflictId === conflict.conflictId &&
              !result.issues.some(
                (next) =>
                  next.conflictId === issue.conflictId &&
                  next.field === issue.field &&
                  next.code === issue.code,
              ),
          ),
        ),
      );
    }
  }
  /** Remove only fulfilled missing-value checks, not ambiguity or conflicts. */
  private clearFilledMissing(draft: Draft): void {
    for (const item of draft.items) {
      const filled = new Set<Question['field']>();
      if (item.materialCode !== null) filled.add('material');
      if (item.quantity !== null) filled.add('quantity');
      const resolved = new Set(
        draft.issues
          .filter(
            (issue) =>
              issue.itemNo === item.itemNo &&
              !issue.conflictId &&
              issue.code.toUpperCase() === 'MISSING' &&
              filled.has(issue.field),
          )
          .map((issue) => issue.field),
      );
      draft.issues = draft.issues.filter(
        (issue) =>
          !(
            issue.itemNo === item.itemNo &&
            !issue.conflictId &&
            issue.code.toUpperCase() === 'MISSING' &&
            resolved.has(issue.field)
          ),
      );
      draft.questions = draft.questions.filter(
        (question) =>
          !(
            question.itemNo === item.itemNo &&
            !question.conflictId &&
            resolved.has(question.field) &&
            !draft.issues.some(
              (issue) =>
                issue.itemNo === item.itemNo && issue.field === question.field,
            )
          ),
      );
    }
  }
  private toSuggestion(
    draft: Draft,
    extracted: Extraction,
    text: string,
    model: string,
  ): Interpretation {
    if (
      extracted.items.length > 99 ||
      new Set(extracted.items.map((i) => i.line_ref)).size !==
        extracted.items.length
    )
      throw new AppError(
        422,
        'REFERENCE_INVALID',
        '주문 라인 참조가 중복됐습니다.',
      );
    const result: Interpretation = {
      interpretationId: randomUUID(),
      baseDraftVersion: draft.draftVersion,
      contractVersion: CONTRACT_VERSION,
      itemSuggestions: [],
      commonSuggestion: {},
      questions: [],
      issues: [],
      conflicts: [],
      manualInputRequired: false,
      specReviewed: !draft.specFileId || draft.specPages.length > 0,
      model,
      promptVersion: PROMPT_VERSION,
    };
    if (extracted.intent === 'NON_ORDER') {
      // Conversation alone supplies no answer or cancellation of an open check.
      result.questions = structuredClone(draft.questions);
      result.issues = structuredClone(draft.issues);
      result.conflicts = structuredClone(draft.conflicts);
      return result;
    }
    const mappings = new Map<string, Suggestion>();
    const assigned = new Set<number>();
    const addQuestion: AddQuestion = (...args) =>
      appendQuestion(result, ...args);
    for (const raw of extracted.items) {
      const existing = this.resolveSuggestedItem(
        draft,
        extracted,
        raw,
        assigned,
      );
      const current =
        existing ??
        (raw.file_ref === null
          ? draft.unboundCandidates.find(
              (candidate) => candidate.lineRef === raw.line_ref,
            )?.fields
          : undefined);
      if (!raw.file_ref) {
        addQuestion(
          existing?.itemNo ?? null,
          'item',
          'FILE_UNRESOLVED',
          '어떤 연결 파일의 제작 조건인지 알려주세요.',
          raw.line_ref,
        );
      }
      const suggestion: Suggestion = {
        itemNo: existing?.itemNo ?? null,
        fileId: raw.file_ref,
        lineRef: raw.line_ref,
        fields: {},
        evidence: [],
      };
      const localIssues = extracted.issues.filter(
        (i) =>
          i.line_ref === raw.line_ref ||
          (!i.line_ref && i.file_ref === raw.file_ref),
      );
      const blocked = new Set(localIssues.map((i) => i.field));
      this.fillSuggestedFields(raw, blocked, suggestion, addQuestion);
      const conflict = this.checkSuggestedOptions(
        current,
        suggestion,
        result,
        addQuestion,
      );
      for (const issue of localIssues)
        addQuestion(
          suggestion.itemNo,
          issue.field,
          issue.type,
          `${draft.files.find((f) => f.fileId === raw.file_ref)?.fileName ?? '파일 미연결 후보'}: ${issue.evidence ?? issue.field} 조건을 확인해주세요.`,
          suggestion.lineRef,
        );
      this.askMissingOptions(
        current,
        suggestion,
        Boolean(conflict),
        addQuestion,
      );
      this.collectEvidence(draft, raw, suggestion, text);
      mappings.set(raw.line_ref, suggestion);
      result.itemSuggestions.push(suggestion);
    }
    this.appendModelQuestions(draft, extracted, mappings, result, addQuestion);
    this.suggestDueDate(draft, extracted, result, addQuestion);
    return result;
  }
  private async extractWithRetry(
    draft: Draft,
    text: string,
  ): Promise<Interpretation | null> {
    let result: Interpretation | null = null;
    let validationErrors: string[] = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      const started = performance.now();
      try {
        const response = await this.provider.extract(
          { draft, text, policy },
          attempt,
          validationErrors,
        );
        let valid = false;
        try {
          const extraction = parseExtraction(response.rawOutput, {
            draft,
            text,
            policy,
          });
          result = this.toSuggestion(draft, extraction, text, response.model);
          this.retainUnresolvedConflicts(draft, result);
          valid = true;
        } finally {
          this.store.log({
            quoteNo: draft.quoteNo,
            kind: 'INTERPRET',
            round: draft.clarificationRounds,
            attempt: attempt + 1,
            promptVersion: PROMPT_VERSION,
            model: response.model,
            latencyMs: response.latencyMs,
            inputText: text,
            output: response.rawOutput,
            valid,
            error: valid ? undefined : 'SCHEMA_OR_REFERENCE_INVALID',
          });
        }
        break;
      } catch (error) {
        const { code, message } = modelFailure(error);
        validationErrors = [message];
        // Schema-invalid raw outputs were already logged above; transport failures have no raw output.
        if (!['SCHEMA_INVALID', 'REFERENCE_INVALID'].includes(code)) {
          this.store.log({
            quoteNo: draft.quoteNo,
            kind: 'INTERPRET',
            round: draft.clarificationRounds,
            attempt: attempt + 1,
            promptVersion: PROMPT_VERSION,
            model: 'unavailable',
            latencyMs: Math.round(performance.now() - started),
            inputText: text,
            output: '',
            valid: false,
            error: code,
          });
        }
        if (
          [
            'MODEL_DISABLED',
            'MODEL_CALL_LIMIT',
            'MODEL_NOT_CONFIGURED',
          ].includes(code)
        )
          break;
      }
    }
    return result;
  }
  private recordInterpretation(
    draft: Draft,
    result: Interpretation | null,
    isFollowup: boolean,
  ): void {
    if (result) {
      draft.pending = result;
      this.rememberUnbound(draft, result);
      draft.questions = result.questions;
      draft.issues = result.issues;
      draft.conflicts = result.conflicts;
      this.includeCandidateTargets(draft);
      for (const question of result.questions)
        draft.messages.push({
          role: 'assistant',
          text: question.message,
          at: new Date().toISOString(),
        });
      if (
        isFollowup &&
        draft.clarificationRounds >= 2 &&
        result.questions.length
      )
        this.addReason(draft, 'AI_UNRESOLVED');
      if (draft.specFileId && !result.specReviewed)
        this.addReason(draft, 'SPEC_UNREVIEWED');
      draft.intakeStatus = 'NEEDS_INPUT'; // Suggestions have not yet been accepted by the customer.
    } else {
      draft.failedRounds++;
      if (draft.failedRounds >= 2) this.addReason(draft, 'AI_REPEATED_FAILURE');
      draft.pending = null;
      draft.intakeStatus = 'MANUAL_INPUT_REQUIRED';
    }
  }
  private candidateTarget(
    draft: Draft,
    file: FileRef,
    targetItemNo?: number,
  ): {
    attached: FileRef | undefined;
    item: Draft['items'][number] | undefined;
  } {
    if (!file.fileId || !file.fileName || !['MM', 'INCH'].includes(file.unit))
      throw new AppError(
        400,
        'FILE_NOT_ATTACHED',
        '선택한 파일을 확인해주세요.',
      );
    const attached = draft.files.find((entry) => entry.fileId === file.fileId);
    if (
      attached &&
      (attached.fileName !== file.fileName || attached.unit !== file.unit)
    )
      throw new AppError(
        400,
        'FILE_NOT_ATTACHED',
        '파일 정보가 일치하지 않습니다.',
      );
    const item =
      targetItemNo === undefined
        ? undefined
        : draft.items.find((entry) => entry.itemNo === targetItemNo);
    if (targetItemNo !== undefined && (!item || item.fileId !== file.fileId))
      throw new AppError(
        400,
        'REFERENCE_INVALID',
        '선택한 품목과 파일이 일치하지 않습니다.',
      );
    return { attached, item };
  }
  private resolveSuggestedItem(
    draft: Draft,
    extracted: Extraction,
    raw: RawItem,
    assigned: Set<number>,
  ): Draft['items'][number] | undefined {
    if (
      raw.file_ref !== null &&
      !draft.files.some((f) => f.fileId === raw.file_ref)
    )
      throw new AppError(
        422,
        'REFERENCE_INVALID',
        '연결되지 않은 파일을 참조했습니다.',
      );
    let existing = draft.items.find((i) => `ITEM-${i.itemNo}` === raw.line_ref);
    if (existing && existing.fileId !== raw.file_ref)
      throw new AppError(
        422,
        'REFERENCE_INVALID',
        '품목과 파일 참조가 맞지 않습니다.',
      );
    if (!existing && raw.file_ref && !raw.line_ref.startsWith('NEW-')) {
      const possible = draft.items.filter(
        (i) => i.fileId === raw.file_ref && !assigned.has(i.itemNo),
      );
      if (
        possible.length === 1 &&
        (extracted.items.filter((i) => i.file_ref === raw.file_ref).length ===
          1 ||
          (!possible[0].materialCode && !possible[0].quantity))
      )
        existing = possible[0];
    }
    if (existing) assigned.add(existing.itemNo);
    return existing;
  }
  private fillSuggestedFields(
    raw: RawItem,
    blocked: Set<string>,
    suggestion: Suggestion,
    addQuestion: AddQuestion,
  ): void {
    if (raw.material !== null && !blocked.has('material'))
      suggestion.fields.materialCode = raw.material;
    if (
      raw.quantity !== null &&
      !blocked.has('quantity') &&
      Number.isSafeInteger(raw.quantity) &&
      raw.quantity >= 1 &&
      raw.quantity <= 10000
    )
      suggestion.fields.quantity = raw.quantity;
    else if (raw.quantity !== null)
      addQuestion(
        suggestion.itemNo,
        'quantity',
        'QUANTITY_INVALID',
        '수량은 1~10,000개 중 몇 개인가요?',
        suggestion.lineRef,
      );
    if (
      ['specified', 'explicit_none'].includes(raw.finishes.mode) &&
      !blocked.has('finishes')
    )
      suggestion.fields.finishCodes = raw.finishes.codes;
    if (raw.layer_height_mm !== null && !blocked.has('layer_height_mm'))
      suggestion.fields.layerHeightMm = raw.layer_height_mm;
  }
  private checkSuggestedOptions(
    current: Partial<Options> | undefined,
    suggestion: Suggestion,
    result: Interpretation,
    addQuestion: AddQuestion,
  ): ReturnType<typeof holdConflictingOptions> {
    const combined = {
      ...emptyOptions(),
      ...current,
      ...suggestion.fields,
    };
    const material = combined.materialCode
      ? getMaterial(combined.materialCode)
      : null;
    if (suggestion.fields.materialCode && !material) {
      delete suggestion.fields.materialCode;
      addQuestion(
        suggestion.itemNo,
        'material',
        'UNSUPPORTED',
        '지원하는 재질을 선택해주세요.',
        suggestion.lineRef,
      );
    }
    const conflict = holdConflictingOptions(suggestion, {
      ...emptyOptions(),
      ...current,
    });
    if (conflict) {
      result.conflicts.push(conflict);
      for (const field of conflict.fields)
        addQuestion(
          suggestion.itemNo,
          field,
          'INCOMPATIBLE',
          conflict.message,
          suggestion.lineRef,
        );
      for (const entry of [...result.questions, ...result.issues])
        if (
          entry.lineRef === suggestion.lineRef &&
          conflict.fields.includes(entry.field)
        )
          entry.conflictId = conflict.conflictId;
    }
    return conflict;
  }
  private askMissingOptions(
    current: Partial<Options> | undefined,
    suggestion: Suggestion,
    conflict: boolean,
    addQuestion: AddQuestion,
  ): void {
    const effective = {
      ...emptyOptions(),
      ...current,
      ...suggestion.fields,
    };
    if (effective.materialCode === null && !conflict)
      addQuestion(
        suggestion.itemNo,
        'material',
        'MISSING',
        '어떤 재질로 제작할까요?',
        suggestion.lineRef,
      );
    if (effective.quantity === null)
      addQuestion(
        suggestion.itemNo,
        'quantity',
        'MISSING',
        '몇 개 제작할까요?',
        suggestion.lineRef,
      );
  }
  private collectEvidence(
    draft: Draft,
    raw: RawItem,
    suggestion: Suggestion,
    text: string,
  ): void {
    for (const [field, quote] of Object.entries(raw.raw_fields)) {
      if (!quote) continue;
      const page = draft.specPages.find((p) =>
        p.text.replace(/\s/g, '').includes(quote.replace(/\s/g, '')),
      );
      if (page)
        suggestion.evidence.push({
          itemNo: suggestion.itemNo,
          field: field as keyof RawItem['raw_fields'],
          source: 'SPEC_DOC',
          quote,
          page: page.page,
          specFileId: draft.specFileId!,
        });
      else if (
        (
          text +
          draft.messages
            .filter((m) => m.role === 'customer')
            .map((m) => m.text)
            .join('\n')
        )
          .replace(/\s/g, '')
          .includes(quote.replace(/\s/g, ''))
      )
        suggestion.evidence.push({
          itemNo: suggestion.itemNo,
          field: field as keyof RawItem['raw_fields'],
          source: 'TEXT',
          quote,
        });
    }
  }
  private appendModelQuestions(
    draft: Draft,
    extracted: Extraction,
    mappings: Map<string, Suggestion>,
    result: Interpretation,
    addQuestion: AddQuestion,
  ): void {
    for (const q of extracted.clarification_questions) {
      if (
        q.line_refs.some(
          (ref) => !extracted.items.some((i) => i.line_ref === ref),
        ) ||
        q.file_refs.some((ref) => !draft.files.some((f) => f.fileId === ref))
      )
        throw new AppError(
          422,
          'REFERENCE_INVALID',
          '질문 대상 참조가 올바르지 않습니다.',
        );
      const targets = q.line_refs.length
        ? q.line_refs.map((lineRef) => ({
            itemNo: mappings.get(lineRef)?.itemNo ?? null,
            lineRef,
          }))
        : [{ itemNo: null, lineRef: null }];
      for (const { itemNo, lineRef } of targets)
        for (const field of q.fields) {
          const existing = result.questions.find(
            (question) =>
              question.itemNo === itemNo &&
              question.field === field &&
              (itemNo !== null || (question.lineRef ?? null) === lineRef),
          );
          if (existing) existing.message = q.question;
          else
            addQuestion(itemNo, field, 'MODEL_QUESTION', q.question, lineRef);
        }
    }
  }
  private suggestDueDate(
    draft: Draft,
    extracted: Extraction,
    result: Interpretation,
    addQuestion: AddQuestion,
  ): void {
    const dates = [
      ...new Set(
        extracted.items
          .filter((i) => i.due.mode === 'DATE')
          .map((i) => i.due.date),
      ),
    ];
    if (dates.length > 1)
      addQuestion(
        null,
        'due',
        'CONFLICT',
        '견적 전체에 적용할 희망 납기를 하나로 정해주세요.',
      );
    else if (dates.length === 1) {
      const due = dates[0];
      if (!due || !validDate(due) || due < this.referenceDate(draft))
        addQuestion(
          null,
          'due',
          'INVALID_DATE',
          '기준일 이후의 유효한 희망 납기를 알려주세요.',
        );
      else if (!extracted.issues.some((i) => i.field === 'due'))
        result.commonSuggestion.requestedDueDate = due;
    } else if (extracted.items.some((i) => i.due.mode === 'FLEXIBLE'))
      result.commonSuggestion.requestedDueDate = null;
  }
}

function appendMissing<T>(
  target: T[],
  source: T[],
  equal: (left: T, right: T) => boolean,
): void {
  for (const entry of source) {
    if (!target.some((existing) => equal(existing, entry))) target.push(entry);
  }
}

function modelFailure(error: unknown): { code: string; message: string } {
  return error instanceof AppError
    ? { code: error.code, message: error.message }
    : { code: 'MODEL_ERROR', message: '응답을 검증할 수 없습니다.' };
}

type AddQuestion = (
  itemNo: number | null,
  field: Question['field'],
  code: string,
  message: string,
  lineRef?: string | null,
) => void;
function appendQuestion(
  result: Interpretation,
  itemNo: number | null,
  field: Question['field'],
  code: string,
  message: string,
  lineRef: string | null = null,
): void {
  if (
    !result.questions.some(
      (q) =>
        q.itemNo === itemNo &&
        q.field === field &&
        (itemNo !== null || (q.lineRef ?? null) === lineRef),
    )
  )
    result.questions.push({
      questionId: randomUUID(),
      itemNo,
      lineRef,
      field,
      message,
    });
  result.issues.push({ itemNo, lineRef, field, code, message });
}
