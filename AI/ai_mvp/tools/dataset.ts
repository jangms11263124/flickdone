import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DATASET } from '../src/assets.js';
import type { GoldRow, InputRow, MetaRow } from './eval-types.js';

export const readJsonl = <T>(path: string): T[] =>
  readFileSync(path, 'utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as T);
export function readCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [],
    field = '',
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = !quoted;
    } else if (c === ',' && !quoted) {
      row.push(field);
      field = '';
    } else if (c === '\n' && !quoted) {
      row.push(field.replace(/\r$/, ''));
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (quoted) throw new Error('reviews.csv has an unclosed quoted field');
  if (field || row.length) {
    row.push(field.replace(/\r$/, ''));
    rows.push(row);
  }
  return rows;
}
export function loadDataset() {
  const inputs = new Map(
    readJsonl<InputRow>(resolve(DATASET, 'inputs.jsonl')).map((r) => [
      r.case_id,
      r.input,
    ]),
  );
  const gold = new Map(
    readJsonl<GoldRow>(resolve(DATASET, 'gold.jsonl')).map((r) => [
      r.case_id,
      r.gold,
    ]),
  );
  const meta = new Map(
    readJsonl<MetaRow>(resolve(DATASET, 'meta.jsonl')).map((r) => [
      r.case_id,
      r,
    ]),
  );
  if (
    !inputs.size ||
    inputs.size !== gold.size ||
    inputs.size !== meta.size ||
    [...inputs.keys()].some((id) => !gold.has(id) || !meta.has(id))
  )
    throw new Error('Dataset case IDs do not agree');
  const [header, ...csv] = readCsv(
    readFileSync(resolve(DATASET, 'reviews.csv'), 'utf8').replace(
      /^\uFEFF/,
      '',
    ),
  );
  const reviews = csv
    .map((cells) =>
      Object.fromEntries(header.map((h, i) => [h, (cells[i] ?? '').trim()])),
    )
    .filter(
      (row) =>
        row.status?.toUpperCase() === 'REVIEWED' &&
        row.reviewer &&
        row.reviewed_at,
    );
  return { inputs, gold, meta, reviews };
}
