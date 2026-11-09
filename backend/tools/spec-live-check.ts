/**
 * 사양서(F1-04) 실제 모델 확인. 합성 사양서 8건을 실제 Qwen VLM으로 전사하고, 전사한 글로 실제
 * 해석까지 해서 정답(gold.json)과 필드별로 비교한다. DB·저장소는 쓰지 않는다.
 *
 *   pnpm --filter backend ai:spec-live
 *
 * 루트 .env의 QWEN_*를 읽는다(키·주소는 출력하지 않는다). PDF 사례는 Poppler(pdftoppm)가
 * 있을 때만 돌리고 없으면 SKIPPED로 남긴다. 결과는 ../tmp/spec-live-<시각>.json에 저장한다.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { AiIntakeService } from '../src/ai/intake.service';
import type { IntakeInput } from '../src/ai/intake.types';
import { QwenIntakeProvider } from '../src/ai/qwen-intake.provider';
import {
  SpecReadError,
  splitPages,
  type SpecPage,
} from '../src/ai/spec-document';
import { maskIntakeLog } from '../src/ai/intake-log';
import { renderSpec } from '../src/ai/spec-renderer';
import { QwenSpecTranscriber } from '../src/ai/spec-transcriber';
import { validateEnv, type Env } from '../src/config/env';

type Gold = {
  materialCode: string | null;
  quantity: number | null;
  finishCodes: string[];
  dimensionsMm: number[] | null;
  mustNotContain?: string[];
};
type Row = {
  name: string;
  status: string;
  checks?: Record<string, boolean>;
  transcribeSeconds?: number;
  interpretSeconds?: number;
  [key: string]: unknown;
};
type Policy = {
  materials: {
    code: string;
    name: string;
    sec_per_layer: Record<string, number>;
    finishes_allowed: string[];
    active: boolean;
  }[];
  finishes: { code: string; name: string; required: boolean }[];
  review_rules: { keywords: string[]; prohibited_keywords: string[] };
};

const samples = resolve(__dirname, '../test/support/spec-samples');
const gold = (
  JSON.parse(readFileSync(resolve(samples, 'gold.json'), 'utf8')) as {
    cases: Record<string, Gold>;
  }
).cases;
const policy = JSON.parse(
  readFileSync(
    resolve(__dirname, '../test/support/intake-policy.sample.json'),
    'utf8',
  ),
) as Policy;
const optional = new Set(
  policy.finishes.filter((f) => !f.required).map((f) => f.code),
);
const config = new ConfigService<Env, true>({
  ...validateEnv(process.env),
  AI_MVP_ENABLE_MODEL: '1',
  AI_MVP_MAX_MODEL_CALLS: 80,
  AI_MODEL_CALL_LIMIT_MODE: 'cumulative',
});
const transcriber = new QwenSpecTranscriber(config);
const intake = new AiIntakeService(new QwenIntakeProvider(config));
const poppler = spawnSync('pdftoppm', ['-v']).error === undefined;

function input(pages: SpecPage[]): IntakeInput {
  return {
    text: '첨부한 사양서대로 제작 부탁드립니다.',
    today: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(
      new Date(),
    ),
    items: [
      {
        itemNo: 1,
        fileName: 'part.stl',
        fileRef: 'fil_spec_live',
        current: {
          materialCode: null,
          quantity: null,
          finishCodes: [],
          layerHeightMm: null,
        },
      },
    ],
    history: [],
    materials: policy.materials
      .filter((m) => m.active)
      .map((m) => ({
        code: m.code,
        name: m.name,
        layerHeightsMm: Object.keys(m.sec_per_layer).map(Number),
        allowedFinishCodes: m.finishes_allowed.filter((c) => optional.has(c)),
      })),
    finishes: policy.finishes
      .filter((f) => !f.required)
      .map(({ code, name }) => ({ code, name })),
    keywords: {
      caution: policy.review_rules.keywords,
      prohibited: policy.review_rules.prohibited_keywords,
    },
    specPages: pages.map(({ page, text }) => ({ page, text })),
  };
}

async function transcribe(images: Awaited<ReturnType<typeof renderSpec>>) {
  let errors: string[] = [];
  let seconds = 0;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const result = await transcriber.transcribe(images, errors);
    seconds += result.latencyMs / 1000;
    try {
      return {
        pages: splitPages(
          maskIntakeLog(result.rawOutput),
          images.map((i) => i.page),
        ),
        seconds,
        attempts: attempt,
        model: result.model,
      };
    } catch (error) {
      if (!(error instanceof SpecReadError)) throw error;
      errors = ['보낸 쪽마다 ===PAGE_n=== 구분선으로 전사'];
    }
  }
  return { pages: null, seconds, attempts: 2, model: null };
}

async function main() {
  const rows: Row[] = [];
  const selected = process.env.SPEC_LIVE_CASES?.split(',');
  for (const name of readdirSync(samples)
    .filter((f) => f in gold && (!selected || selected.includes(f)))
    .sort()) {
    const expected = gold[name]!;
    if (name.endsWith('.pdf') && !poppler) {
      rows.push({ name, status: 'SKIPPED_NO_POPPLER' });
      continue;
    }
    try {
      const images = await renderSpec(readFileSync(resolve(samples, name)));
      const read = await transcribe(images);
      if (!read.pages) {
        rows.push({ name, status: 'SPEC_PAGE_MISMATCH', ...read });
        continue;
      }
      const started = performance.now();
      const result = await intake.parseOrderRequest(input(read.pages));
      const interpretSeconds = (performance.now() - started) / 1000;
      const fields = result.items[0]?.fields ?? {};
      const dims = read.pages.find((p) => p.dimensions)?.dimensions ?? null;
      const transcript = read.pages.map((p) => p.text).join('\n');
      const checks = {
        materialCode: (fields.materialCode ?? null) === expected.materialCode,
        quantity: (fields.quantity ?? null) === expected.quantity,
        finishCodes:
          JSON.stringify([...(fields.finishCodes ?? [])].sort()) ===
          JSON.stringify([...expected.finishCodes].sort()),
        dimensions:
          JSON.stringify(dims ? [dims.x, dims.y, dims.z] : null) ===
          JSON.stringify(expected.dimensionsMm),
        masked: (expected.mustNotContain ?? []).every(
          (text) => !transcript.includes(text),
        ),
      };
      rows.push({
        name,
        status: result.manualInputRequired
          ? 'MANUAL_INPUT'
          : Object.values(checks).every(Boolean)
            ? 'OK'
            : 'CHECK_FAILED',
        pages: read.pages.length,
        transcribeSeconds: Math.round(read.seconds * 10) / 10,
        transcribeAttempts: read.attempts,
        interpretSeconds: Math.round(interpretSeconds * 10) / 10,
        model: read.model,
        fields,
        evidence: result.items[0]?.evidence ?? {},
        dimensions: dims,
        questions: result.questions,
        transcript,
        attemptErrors: result.attempts.map((attempt) => attempt.error),
        checks,
      });
    } catch (error) {
      // 예외 메시지에는 주소가 섞일 수 있어 코드만 남긴다
      const code =
        error instanceof SpecReadError
          ? error.code
          : error instanceof Error && /^[A-Z_]+$/.test(error.message)
            ? error.message
            : 'FAILED';
      rows.push({ name, status: code });
    }
  }
  const scored = rows.filter(
    (row): row is Row & { checks: Record<string, boolean> } =>
      row.checks !== undefined,
  );
  const fieldsChecked = scored.flatMap((row) =>
    ['materialCode', 'quantity', 'finishCodes'].map((key) => row.checks[key]),
  );
  const summary = {
    cases: rows.length,
    scored: scored.length,
    passed: rows.filter((row) => row.status === 'OK').length,
    failed: rows.filter(
      (row) => !['OK', 'SKIPPED_NO_POPPLER'].includes(row.status),
    ).length,
    skipped: rows.filter((row) => row.status === 'SKIPPED_NO_POPPLER').length,
    fieldAccuracy: fieldsChecked.length
      ? fieldsChecked.filter(Boolean).length / fieldsChecked.length
      : null,
    dimensionsCorrect: scored.filter((row) => row.checks.dimensions).length,
    maskingCorrect: scored.filter((row) => row.checks.masked).length,
  };
  const out = resolve(__dirname, '../../tmp');
  mkdirSync(out, { recursive: true });
  const file = resolve(
    out,
    `spec-live-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
  );
  writeFileSync(
    file,
    JSON.stringify({ summary, poppler, rows }, null, 2) + '\n',
    'utf8',
  );
  console.table(
    rows.map((row) => ({
      name: row.name,
      status: row.status,
      ...(row.checks ?? {}),
      sec:
        row.transcribeSeconds === undefined
          ? ''
          : `${row.transcribeSeconds}+${row.interpretSeconds}`,
    })),
  );
  console.log(JSON.stringify(summary));
  console.log(`결과 파일: ${file}`);
}

void main();
