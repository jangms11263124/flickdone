import type {
  Extraction,
  ModelContext,
  ModelProvider,
  ModelResult,
  RawItem,
  SpecImage,
} from '../src/contracts.js';

export const rawItem = (patch: Partial<RawItem> = {}): RawItem => ({
  line_ref: 'ITEM-1',
  file_ref: 'fil_one',
  material: 'STD_GREY',
  quantity: 3,
  layer_height_mm: null,
  finishes: { mode: 'unspecified', codes: [] },
  due: { mode: 'UNSPECIFIED', date: null },
  raw_fields: { material: '회색', quantity: '3개', finishes: null, due: null },
  ...patch,
});
export const extraction = (
  items = [rawItem()],
  patch: Partial<Extraction> = {},
): Extraction => ({
  intent: 'ORDER_REQUEST',
  items,
  issues: [],
  clarification_questions: [],
  ...patch,
});
export class FakeProvider implements ModelProvider {
  readonly enabled = false;
  responses: (string | Error | (() => Promise<string>))[];
  contexts: ModelContext[] = [];
  specOutput =
    '{"pages":[{"page":1,"text":"회색 3개","dimensionsMm":null,"dimensionsQuote":null}]}';
  calls = 0;
  constructor(responses: (string | Error | (() => Promise<string>))[] = []) {
    this.responses = responses;
  }
  async extract(context: ModelContext): Promise<ModelResult> {
    this.calls++;
    this.contexts.push(structuredClone(context));
    const response = this.responses.shift();
    if (response instanceof Error) throw response;
    if (response === undefined) throw new Error('테스트 응답 소진');
    return {
      rawOutput: typeof response === 'function' ? await response() : response,
      model: 'TEST_DOUBLE',
      latencyMs: 1,
    };
  }
  async readSpec(_images: SpecImage[]): Promise<ModelResult> {
    return { rawOutput: this.specOutput, model: 'TEST_DOUBLE', latencyMs: 1 };
  }
}
export const files = [
  { fileId: 'fil_one', fileName: 'one.stl', unit: 'MM' as const },
  { fileId: 'fil_two', fileName: 'two.stl', unit: 'MM' as const },
];
