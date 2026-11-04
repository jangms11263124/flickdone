import type { Draft, FileRef } from '../src/contracts.js';
import type { Policy } from '../src/policy-types.js';
type Meta = {
  materials: Policy['materials'];
  finishes: Policy['finishes'];
  demoFiles: FileRef[];
  modelEnabled: boolean;
};
let draft: Draft;
let meta: Meta;
const el = <T extends HTMLElement = HTMLElement>(id: string): T =>
  document.getElementById(id) as T;
const text = (tag: string, value: string, className = '') => {
  const node = document.createElement(tag);
  node.textContent = value;
  node.className = className;
  return node;
};
async function api<T = Draft>(
  path: string,
  method = 'GET',
  data?: unknown,
): Promise<T> {
  const response = await fetch('/api/v1' + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const value: unknown = await response.json();
  if (!response.ok)
    throw new Error(
      (value as { error?: { message?: string } }).error?.message ??
        '요청에 실패했습니다.',
    );
  return value as T;
}
async function act(work: () => Promise<void>): Promise<void> {
  document
    .querySelectorAll<HTMLButtonElement>('button')
    .forEach((b) => (b.disabled = true));
  el('message').className = '';
  el('message').textContent = '처리하고 있습니다…';
  try {
    await work();
    render();
    el('message').textContent = '반영했습니다.';
  } catch (error) {
    el('message').textContent =
      error instanceof Error ? error.message : '요청 실패';
    el('message').className = 'error';
  } finally {
    document
      .querySelectorAll<HTMLButtonElement>('button')
      .forEach((b) => (b.disabled = false));
  }
}
function requireDraft(): void {
  if (!draft) throw new Error('먼저 새 초안을 만들어주세요.');
}
function url(action = '') {
  return `/quotes/${draft.quoteNo}${action ? '/' + action : ''}`;
}
function render(): void {
  if (!draft) return;
  localStorage.setItem('orinu-ai-last-quote', draft.quoteNo);
  el('draft-label').textContent =
    `${draft.quoteNo} · 초안 버전 ${draft.draftVersion}`;
  el('questions').textContent = draft.questions
    .map((q) => q.message)
    .join('\n');
  const suggestions = el('suggestion');
  suggestions.replaceChildren();
  renderPending(suggestions);
  renderCandidates(suggestions);
  renderConflicts(suggestions);
  renderItems();
  el<HTMLInputElement>('due').value = draft.requestedDueDate ?? '';
  el('state').textContent =
    `입력 상태: ${{ NEEDS_INPUT: '확인 필요', READY_FOR_ESTIMATE: '견적 계산에 필요한 입력 준비됨', MANUAL_INPUT_REQUIRED: '직접 입력 필요' }[draft.intakeStatus]}${draft.reviewReasons.length ? ' · 운영자 검토 사유: ' + draft.reviewReasons.join(', ') : ''} · 되물음 답변 ${draft.clarificationRounds}/2회`;
  el('json').textContent = JSON.stringify(draft, null, 2);
  const spec = el('spec-result');
  spec.replaceChildren();
  for (const page of draft.specPages)
    spec.append(text('p', `${page.page}쪽: ${page.text}`));
}
el('create').onclick = () =>
  act(async () => {
    const selected = [
      ...document.querySelectorAll<HTMLInputElement>('#files input:checked'),
    ].map((input) => ({ fileId: input.value }));
    draft = await api('/quotes', 'POST', { items: selected });
  });
el('interpret').onclick = () =>
  act(async () => {
    requireDraft();
    const request = el<HTMLTextAreaElement>('request');
    draft = await api(url('interpret'), 'POST', {
      baseDraftVersion: draft.draftVersion,
      text: request.value,
      answerQuestionIds: draft.questions.map((q) => q.questionId),
    });
    request.value = '';
  });
el('save').onclick = () =>
  act(async () => {
    requireDraft();
    const edits = [...document.querySelectorAll<HTMLElement>('.item')].map(
      readItemEdit,
    );
    for (const edit of edits)
      draft = await api(url(`items/${edit.itemNo}`), 'PATCH', {
        baseDraftVersion: draft.draftVersion,
        options: edit.options,
      });
  });
el('add').onclick = () =>
  act(async () => {
    requireDraft();
    if (!draft.files.length)
      throw new Error('파일 미연결 후보에서 연결할 파일을 선택해주세요.');
    draft = await api(url('items'), 'POST', {
      baseDraftVersion: draft.draftVersion,
      fileId: draft.files[0].fileId,
    });
  });
el('save-due').onclick = () =>
  act(async () => {
    requireDraft();
    draft = await api(url(), 'PATCH', {
      baseDraftVersion: draft.draftVersion,
      requestedDueDate: el<HTMLInputElement>('due').value || null,
    });
  });
el('read-spec').onclick = () =>
  act(async () => {
    requireDraft();
    const file = el<HTMLInputElement>('spec').files?.[0];
    if (!file) throw new Error('사양서를 선택해주세요.');
    if (file.size > 20 * 1024 * 1024)
      throw new Error('사양서는 20MB 이하로 선택해주세요.');
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result !== 'string') {
          reject(new Error('파일을 읽을 수 없습니다.'));
          return;
        }
        resolve(reader.result.split(',')[1]);
      };
      reader.onerror = () => reject(new Error('파일을 읽을 수 없습니다.'));
      reader.readAsDataURL(file);
    });
    draft = await api(url('spec'), 'POST', {
      baseDraftVersion: draft.draftVersion,
      fileName: file.name,
      dataBase64: base64,
    });
  });
await act(async () => {
  meta = await api<Meta>('/meta');
  el('connection').textContent = meta.modelEnabled
    ? '내부 Qwen 해석 연결이 켜져 있습니다.'
    : '실제 모델 호출은 꺼져 있습니다. 직접 입력과 저장을 확인할 수 있습니다.';
  for (const file of meta.demoFiles) {
    const label = text('label', file.fileName, 'inline');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = file.fileId;
    checkbox.checked = file === meta.demoFiles[0];
    label.prepend(checkbox);
    el('files').append(label);
  }
  const linked = new URL(globalThis.location.href).searchParams.get('quoteNo');
  const previous =
    linked && /^Q-\d{6}-\d{4,}$/.test(linked)
      ? linked
      : localStorage.getItem('orinu-ai-last-quote');
  if (previous) {
    try {
      draft = await api(`/quotes/${previous}`);
    } catch {
      localStorage.removeItem('orinu-ai-last-quote');
    }
  }
});

function renderPending(suggestions: HTMLElement): void {
  if (draft.pending) {
    suggestions.append(text('h3', 'AI가 제안한 옵션'));
    for (const suggestion of draft.pending.itemSuggestions) {
      const file = draft.files.find((f) => f.fileId === suggestion.fileId);
      suggestions.append(
        text(
          'p',
          `${suggestion.itemNo === null ? '새 품목' : '품목 ' + suggestion.itemNo} · ${file?.fileName}: ${JSON.stringify(suggestion.fields)}`,
        ),
      );
      for (const evidence of suggestion.evidence)
        suggestions.append(
          text(
            'p',
            `${evidence.source === 'SPEC_DOC' ? '사양서 ' + evidence.page + '쪽' : '고객 요청'}: “${evidence.quote}”`,
            'muted',
          ),
        );
    }
    if (draft.pending.commonSuggestion.requestedDueDate)
      suggestions.append(
        text(
          'p',
          '공통 납기 제안: ' + draft.pending.commonSuggestion.requestedDueDate,
        ),
      );
    const apply = text('button', '제안을 폼에 반영');
    apply.onclick = () =>
      act(async () => {
        draft = await api(url('apply-suggestion'), 'POST', {
          baseDraftVersion: draft.draftVersion,
          interpretationId: draft.pending!.interpretationId,
        });
      });
    suggestions.append(apply);
  }
}
function renderCandidates(suggestions: HTMLElement): void {
  if (draft.unboundCandidates.length) {
    suggestions.append(text('h3', '파일 연결을 기다리는 제작 조건'));
    suggestions.append(
      text('p', '제안을 폼에 반영한 뒤 파일과 품목을 직접 선택해주세요.'),
    );
    for (const candidate of draft.unboundCandidates) {
      const materialName =
        meta.materials.find(
          (entry) => entry.code === candidate.fields.materialCode,
        )?.name ?? '재질 확인 필요';
      suggestions.append(
        text(
          'p',
          `${materialName} · 수량 ${candidate.fields.quantity ?? '확인 필요'}`,
        ),
      );
      const target = document.createElement('select');
      target.setAttribute('aria-label', `${candidate.lineRef} 파일·품목 선택`);
      target.append(new Option('연결할 파일·품목 선택', ''));
      for (const file of meta.demoFiles) {
        target.append(
          new Option(
            `${file.fileName} · 새 품목으로 연결`,
            JSON.stringify({ fileId: file.fileId }),
          ),
        );
        for (const item of draft.items.filter(
          (entry) => entry.fileId === file.fileId,
        ))
          target.append(
            new Option(
              `${file.fileName} · 품목 ${item.itemNo}에 연결`,
              JSON.stringify({
                fileId: file.fileId,
                targetItemNo: item.itemNo,
              }),
            ),
          );
      }
      const bind = text('button', '선택한 파일·품목에 연결');
      bind.onclick = () =>
        act(async () => {
          if (!target.value)
            throw new Error('연결할 파일·품목을 직접 선택해주세요.');
          draft = await api(
            url(`candidates/${candidate.candidateId}/bind`),
            'POST',
            {
              baseDraftVersion: draft.draftVersion,
              ...(JSON.parse(target.value) as {
                fileId: string;
                targetItemNo?: number;
              }),
            },
          );
        });
      suggestions.append(target, bind);
    }
  }
}
function renderConflicts(suggestions: HTMLElement): void {
  if (draft.conflicts.length) {
    suggestions.append(text('h3', '충돌하는 조건의 대안 선택'));
    if (draft.pending)
      suggestions.append(
        text('p', '대안을 선택한 뒤 제안을 폼에 반영해주세요.'),
      );
    for (const conflict of draft.conflicts) {
      suggestions.append(text('p', conflict.message));
      for (const option of conflict.options) {
        const choose = text('button', option.label);
        choose.onclick = () =>
          act(async () => {
            draft = await api(
              url(`conflicts/${conflict.conflictId}/resolve`),
              'POST',
              {
                baseDraftVersion: draft.draftVersion,
                optionId: option.optionId,
              },
            );
          });
        suggestions.append(choose);
      }
      if (!conflict.options.length)
        suggestions.append(
          text(
            'p',
            '현재 제시할 수 있는 대안이 없습니다. 옵션을 직접 수정해주세요.',
          ),
        );
    }
  }
}
function renderItems(): void {
  const items = el('items');
  items.replaceChildren();
  for (const item of draft.items) {
    items.append(renderItem(item));
  }
}

function renderItem(item: Draft['items'][number]): HTMLElement {
  const panel = text('div', '', 'item');
  panel.dataset.itemNo = String(item.itemNo);
  panel.append(
    text(
      'h3',
      `품목 ${item.itemNo} · ${draft.files.find((f) => f.fileId === item.fileId)?.fileName}`,
    ),
  );
  const grid = text('div', '', 'grid');
  const material = document.createElement('select');
  material.name = 'material';
  material.setAttribute('aria-label', `품목 ${item.itemNo} 재질`);
  material.append(new Option('재질 선택', ''));
  for (const m of meta.materials) material.append(new Option(m.name, m.code));
  material.value = item.materialCode ?? '';
  const quantity = document.createElement('input');
  quantity.type = 'number';
  quantity.name = 'quantity';
  quantity.min = '1';
  quantity.max = '10000';
  quantity.step = '1';
  quantity.value = item.quantity === null ? '' : String(item.quantity);
  quantity.setAttribute('aria-label', `품목 ${item.itemNo} 수량`);
  const layer = document.createElement('select');
  layer.name = 'layer';
  layer.setAttribute('aria-label', `품목 ${item.itemNo} 레이어 두께`);
  for (const [label, control] of [
    ['재질', material],
    ['수량', quantity],
    ['레이어 두께', layer],
  ] as const) {
    const field = text('label', label);
    field.append(control);
    grid.append(field);
  }
  panel.append(grid);
  const finishes = text('div', '');
  let choicesInitialized = false;
  const refreshChoices = () => {
    const selected = meta.materials.find((m) => m.code === material.value);
    const previousLayer = choicesInitialized
      ? layer.value
      : String(item.layerHeightMm ?? '');
    const selectedFinishes = choicesInitialized
      ? [...finishes.querySelectorAll<HTMLInputElement>('input:checked')].map(
          (entry) => entry.value,
        )
      : item.finishCodes;
    layer.replaceChildren();
    layer.append(new Option('기본 0.1mm', ''));
    for (const height of Object.keys(selected?.sec_per_layer ?? {}))
      layer.append(new Option(height + 'mm', height));
    if (
      previousLayer &&
      !Object.keys(selected?.sec_per_layer ?? {}).includes(previousLayer)
    )
      layer.append(
        new Option(previousLayer + 'mm · 조합 확인 필요', previousLayer),
      );
    layer.value = previousLayer;
    finishes.replaceChildren();
    for (const finish of meta.finishes) {
      const label = text('label', finish.name, 'inline');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.name = 'finish';
      checkbox.value = finish.code;
      checkbox.checked = selectedFinishes.includes(finish.code);
      const unsupported = Boolean(
        selected && !selected.finishes_allowed.includes(finish.code),
      );
      checkbox.disabled = unsupported && !checkbox.checked;
      if (unsupported && checkbox.checked)
        label.append(' · 현재 재질에서 해제 필요');
      checkbox.onchange = () => {
        checkbox.disabled = unsupported && !checkbox.checked;
      };
      label.prepend(checkbox);
      finishes.append(label);
    }
    choicesInitialized = true;
  };
  material.onchange = refreshChoices;
  refreshChoices();
  panel.append(finishes);
  const remove = text('button', '이 품목 빼기');
  remove.onclick = () =>
    act(async () => {
      draft = await api(url(`items/${item.itemNo}`), 'DELETE', {
        baseDraftVersion: draft.draftVersion,
      });
    });
  panel.append(remove);
  return panel;
}

function readItemEdit(panel: HTMLElement) {
  const material = panel.querySelector<HTMLSelectElement>('[name=material]');
  const quantity = panel.querySelector<HTMLInputElement>('[name=quantity]');
  const layer = panel.querySelector<HTMLSelectElement>('[name=layer]');
  if (!material || !quantity || !layer)
    throw new Error('품목 입력 화면을 확인해주세요.');
  return {
    itemNo: Number(panel.dataset.itemNo),
    options: {
      materialCode: material.value || null,
      quantity: quantity.value ? Number(quantity.value) : null,
      layerHeightMm: layer.value ? Number(layer.value) : null,
      finishCodes: [
        ...panel.querySelectorAll<HTMLInputElement>('[name=finish]:checked'),
      ].map((input) => input.value),
    },
  };
}
