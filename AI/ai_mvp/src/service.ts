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
  type Item,
  type ModelProvider,
  type Options,
  type Question,
  type SpecImage,
  type SpecPage,
  type Suggestion,
} from './contracts.js';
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
  private busy = new Set<string>();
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
      .replace(/[^0-9]/g, '');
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
            valid = true;
          } finally {
            this.store.log({
              quoteNo,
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
          const code = error instanceof AppError ? error.code : 'MODEL_ERROR';
          validationErrors = [
            error instanceof AppError
              ? error.message
              : '응답을 검증할 수 없습니다.',
          ];
          // Schema-invalid raw outputs were already logged above; transport failures have no raw output.
          if (!['SCHEMA_INVALID', 'REFERENCE_INVALID'].includes(code)) {
            this.store.log({
              quoteNo,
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
      // AI calls do not hold a DB transaction. Recheck the draft before saving.
      this.current(quoteNo, baseVersion);
      draft.messages.push({
        role: 'customer',
        text,
        at: new Date().toISOString(),
      });
      if (!result) {
        draft.failedRounds++;
        if (draft.failedRounds >= 2)
          this.addReason(draft, 'AI_REPEATED_FAILURE');
        draft.pending = null;
        draft.intakeStatus = 'MANUAL_INPUT_REQUIRED';
      } else {
        draft.pending = result;
        draft.questions = result.questions;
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
      }
      return this.store.save(draft, baseVersion, 'INTERPRET_SUGGESTION');
    } finally {
      this.busy.delete(quoteNo);
    }
  }

  apply(quoteNo: string, baseVersion: number, interpretationId: string): Draft {
    const draft = this.current(quoteNo, baseVersion);
    const result = draft.pending;
    if (
      !result ||
      result.interpretationId !== interpretationId ||
      result.baseDraftVersion !== baseVersion - 1
    )
      throw new AppError(409, 'SUGGESTION_STALE', '최신 제안을 확인해주세요.');
    for (const suggestion of result.itemSuggestions) {
      let item =
        suggestion.itemNo === null
          ? null
          : draft.items.find((i) => i.itemNo === suggestion.itemNo);
      if (!item) {
        if (draft.nextItemNo > 99)
          throw new AppError(
            400,
            'ITEM_LIMIT',
            '품목 번호는 99까지 사용할 수 있습니다.',
          );
        item = {
          itemNo: draft.nextItemNo++,
          fileId: suggestion.fileId,
          ...emptyOptions(),
        };
        draft.items.push(item);
      }
      const next = { ...item, ...suggestion.fields };
      const errors = optionErrors(next);
      if (errors.length)
        throw new AppError(400, 'OPTIONS_INVALID', errors.join(' '));
      if (next.materialCode && next.layerHeightMm === null)
        next.layerHeightMm = 0.1;
      Object.assign(item, next);
    }
    if ('requestedDueDate' in result.commonSuggestion)
      draft.requestedDueDate = result.commonSuggestion.requestedDueDate ?? null;
    draft.pending = null;
    this.refresh(draft);
    return this.store.save(draft, baseVersion, 'CUSTOMER_ACCEPT_SUGGESTION');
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
    draft.pending = null;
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
          q.itemNo === itemNo &&
          Object.keys(patch).some((k) => changed[k] === q.field)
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
    draft.pending = null;
    this.refresh(draft);
    return this.store.save(draft, baseVersion, 'CUSTOMER_ADD_ITEM');
  }

  removeItem(quoteNo: string, baseVersion: number, itemNo: number): Draft {
    const draft = this.current(quoteNo, baseVersion);
    if (!draft.items.some((i) => i.itemNo === itemNo))
      throw new AppError(404, 'NOT_FOUND', '품목을 찾을 수 없습니다.');
    draft.items = draft.items.filter((i) => i.itemNo !== itemNo);
    draft.questions = draft.questions.filter((q) => q.itemNo !== itemNo);
    draft.pending = null;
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
    draft.pending = null;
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
    draft.pending = null;
    if (!pages.length) this.addReason(draft, 'SPEC_UNREVIEWED');
    else
      draft.reviewReasons = draft.reviewReasons.filter(
        (r) => r !== 'SPEC_UNREVIEWED',
      );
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
    const complete =
      draft.items.length > 0 &&
      draft.items.every((i) => optionErrors(i, false).length === 0);
    draft.intakeStatus =
      complete && draft.questions.length === 0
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
      manualInputRequired: false,
      specReviewed: !draft.specFileId || draft.specPages.length > 0,
      model,
      promptVersion: PROMPT_VERSION,
    };
    if (extracted.intent === 'NON_ORDER') return result;
    const mappings = new Map<string, Suggestion>();
    const assigned = new Set<number>();
    const addQuestion = (
      itemNo: number | null,
      field: Question['field'],
      code: string,
      message: string,
    ) => {
      if (
        !result.questions.some((q) => q.itemNo === itemNo && q.field === field)
      )
        result.questions.push({
          questionId: randomUUID(),
          itemNo,
          field,
          message,
        });
      result.issues.push({ itemNo, field, code, message });
    };
    for (const raw of extracted.items) {
      if (
        raw.file_ref !== null &&
        !draft.files.some((f) => f.fileId === raw.file_ref)
      )
        throw new AppError(
          422,
          'REFERENCE_INVALID',
          '연결되지 않은 파일을 참조했습니다.',
        );
      let existing = draft.items.find(
        (i) => `ITEM-${i.itemNo}` === raw.line_ref,
      );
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
      if (!raw.file_ref) {
        addQuestion(
          existing?.itemNo ?? null,
          'item',
          'FILE_UNRESOLVED',
          '어떤 연결 파일의 제작 조건인지 알려주세요.',
        );
        continue;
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
      if (raw.material !== null && !blocked.has('material'))
        suggestion.fields.materialCode = raw.material;
      if (
        raw.quantity !== null &&
        !blocked.has('quantity') &&
        Number.isSafeInteger(raw.quantity) &&
        raw.quantity <= 10000
      )
        suggestion.fields.quantity = raw.quantity;
      else if (raw.quantity !== null)
        addQuestion(
          suggestion.itemNo,
          'quantity',
          'QUANTITY_INVALID',
          '수량은 1~10,000개 중 몇 개인가요?',
        );
      if (
        ['specified', 'explicit_none'].includes(raw.finishes.mode) &&
        !blocked.has('finishes')
      )
        suggestion.fields.finishCodes = raw.finishes.codes;
      if (raw.layer_height_mm !== null && !blocked.has('layer_height_mm'))
        suggestion.fields.layerHeightMm = raw.layer_height_mm;
      const combined = {
        ...(existing ?? emptyOptions()),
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
        );
      }
      if (
        material &&
        combined.layerHeightMm !== null &&
        !Object.keys(material.sec_per_layer).some(
          (v) => Number(v) === combined.layerHeightMm,
        )
      ) {
        delete suggestion.fields.layerHeightMm;
        addQuestion(
          suggestion.itemNo,
          'layer_height_mm',
          'UNSUPPORTED',
          `${material.name}에서 지원하는 레이어 두께를 선택해주세요.`,
        );
      }
      if (
        material &&
        combined.finishCodes.some((c) => !material.finishes_allowed.includes(c))
      ) {
        delete suggestion.fields.finishCodes;
        addQuestion(
          suggestion.itemNo,
          'finishes',
          'INCOMPATIBLE',
          `${material.name}에서 사용할 수 있는 후공정을 선택해주세요.`,
        );
      }
      for (const issue of localIssues)
        addQuestion(
          suggestion.itemNo,
          issue.field,
          issue.type,
          `${draft.files.find((f) => f.fileId === raw.file_ref)?.fileName}: ${issue.evidence ?? issue.field} 조건을 확인해주세요.`,
        );
      const effective = {
        ...(existing ?? emptyOptions()),
        ...suggestion.fields,
      };
      if (effective.materialCode === null)
        addQuestion(
          suggestion.itemNo,
          'material',
          'MISSING',
          '어떤 재질로 제작할까요?',
        );
      if (effective.quantity === null)
        addQuestion(
          suggestion.itemNo,
          'quantity',
          'MISSING',
          '몇 개 제작할까요?',
        );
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
      mappings.set(raw.line_ref, suggestion);
      result.itemSuggestions.push(suggestion);
    }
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
        ? q.line_refs.map((ref) => mappings.get(ref)?.itemNo ?? null)
        : [null];
      for (const itemNo of targets)
        for (const field of q.fields) {
          const existing = result.questions.find(
            (question) =>
              question.itemNo === itemNo && question.field === field,
          );
          if (existing) existing.message = q.question;
          else addQuestion(itemNo, field, 'MODEL_QUESTION', q.question);
        }
    }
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
    return result;
  }
}
