import Decimal from 'decimal.js';
import type { printHistory } from '../schema';

/**
 * 더미 출력 이력(`print_history_dummy.csv`)과 형상표(`shapes_metadata.csv`, 회사 제공)를 print_history 행으로 바꾼다.
 * 형상 특징은 더미 데이터 README대로 shape_id로 형상표를 붙여 쓴다. 잘못된 행이 하나라도 있으면 전체를 거부한다
 */
export type HistoryRow = Omit<
  typeof printHistory.$inferInsert,
  'id' | 'embedding' | 'embeddingVersion'
>;

export class HistoryFileError extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join('\n'));
  }
}

const HISTORY_COLUMNS = [
  'history_id',
  'printed_date',
  'shape_id',
  'material_code',
  'layer_height_mm',
  'quantity',
  'predicted_print_min',
  'actual_print_min',
  'predicted_material_ml',
  'actual_material_ml',
  'defect',
  'defect_type',
  'reprinted',
] as const;
const SHAPE_COLUMNS = [
  'shape_id',
  'bbox_x_mm',
  'bbox_y_mm',
  'bbox_z_mm',
  'volume_cm3',
  'surface_area_cm2',
  'overhang_ratio',
] as const;
type HistoryColumn = (typeof HISTORY_COLUMNS)[number];
/** 이력 한 행: 칸 값과, 그 행·칸의 문제를 모으는 함수 */
type RowReader = {
  cell: (column: HistoryColumn) => string;
  bad: (column: string, reason: string) => void;
};

const DECIMAL = /^\d+(\.\d+)?$/;
const MAX_INT4 = 2_147_483_647;
const MAX_MM3 = new Decimal('1e11'); // numeric(14, 3)

/** RFC 4180: 따옴표 안의 쉼표·줄바꿈, ""는 따옴표 한 개. BOM·CRLF를 허용한다. 빈 줄은 ['']로 남겨 행 번호를 지킨다 */
export function parseCsv(text: string): string[][] {
  const src = text.codePointAt(0) === 0xfeff ? text.slice(1) : text;
  // 따옴표 칸 또는 일반 칸 하나와 그 뒤의 구분자
  const field = /(?:"((?:[^"]|"")*)"|([^,\r\n]*))(,|\r\n|\n|\r|$)/y;
  const rows: string[][] = [];
  let row: string[] = [];
  while (field.lastIndex < src.length) {
    const match = field.exec(src);
    // 일반 칸은 빈 문자열과도 맞아 늘 맞는다. 안 맞으면 lastIndex가 0으로 돌아가 무한 반복하므로 멈춘다
    if (!match) throw new HistoryFileError(['CSV를 읽을 수 없음']);
    const [, quoted, plain = '', end = ''] = match;
    // 따옴표 칸이 끝나지 않았거나 닫는 따옴표 뒤에 글자가 이어지면 일반 칸으로 읽혀 여기서 걸린다
    if (plain.startsWith('"'))
      throw new HistoryFileError(['따옴표가 닫히지 않았거나 잘못 쓰임']);
    row.push(quoted === undefined ? plain : quoted.replaceAll('""', '"'));
    if (end !== ',') {
      rows.push(row);
      row = [];
    }
  }
  if (row.length) rows.push([...row, '']); // 남은 칸이 있으면 쉼표로 끝난 마지막 줄: 끝의 빈 칸
  return rows;
}

/**
 * 제목 줄로 칸을 찾는다. 칸 순서는 상관없고, 필요한 칸이 없거나 칸 수가 다른 줄은 문제로 모은다.
 * 행 번호는 제목 줄이 1행인 레코드 순서다 (빈 줄 포함, 따옴표 안 줄바꿈은 한 행)
 */
function readTable<C extends string>(
  file: string,
  text: string,
  columns: readonly C[],
  problems: string[],
) {
  let table: string[][];
  try {
    table = parseCsv(text);
  } catch (error) {
    if (!(error instanceof HistoryFileError)) throw error;
    problems.push(...error.problems.map((p) => `${file}: ${p}`));
    return [];
  }
  const [header = [], ...lines] = table;
  const missing = columns.filter((c) => !header.includes(c));
  if (missing.length) {
    problems.push(`${file}: 제목 줄에 ${missing.join(', ')} 칸이 없음`);
    return [];
  }
  return lines.flatMap((cells, i) => {
    const line = i + 2;
    // 빈 줄과 스프레드시트가 끝에 붙이는 쉼표만 있는 줄(,,,)은 건너뛴다
    if (cells.every((c) => c.trim() === '')) return [];
    if (cells.length !== header.length) {
      problems.push(`${file} ${line}행: 칸 수가 제목 줄과 다름`);
      return [];
    }
    const cell = (c: C) => cells[header.indexOf(c)]!.trim();
    return [{ line, cell }];
  });
}

/**
 * 특징 키·단위(mesh_analyses 칸 이름, mm)는 -114 임베딩과 같은 기준이다.
 * shortcut: overhangRatio 정의는 AI -107 리뷰에서 미확정, 바뀌면 다시 가져오고 임베딩 버전을 올린다
 */
function shapeFeatures(cell: (c: (typeof SHAPE_COLUMNS)[number]) => string) {
  const values = SHAPE_COLUMNS.slice(1).map(cell);
  if (!values.every((v) => DECIMAL.test(v))) return null;
  const [x, y, z, volumeCm3, areaCm2, overhang] = values.map(
    (v) => new Decimal(v),
  ) as [Decimal, Decimal, Decimal, Decimal, Decimal, Decimal];
  if (![x, y, z, volumeCm3, areaCm2].every((d) => d.gt(0)) || overhang.gt(1))
    return null;
  return {
    bboxXMm: x.toNumber(),
    bboxYMm: y.toNumber(),
    bboxZMm: z.toNumber(),
    volumeMm3: volumeCm3.times(1000).toNumber(),
    surfaceAreaMm2: areaCm2.times(100).toNumber(),
    overhangRatio: overhang.toNumber(),
  };
}

/** 형상 번호 → 특징값. 특징값이 빈 형상(깨진 메시)은 이력이 쓸 때만 문제로 본다 */
function readShapes(shapesCsv: string, problems: string[]) {
  const shapes = new Map<string, ReturnType<typeof shapeFeatures>>();
  for (const { line, cell } of readTable(
    'shapes_metadata.csv',
    shapesCsv,
    SHAPE_COLUMNS,
    problems,
  )) {
    const id = cell('shape_id');
    if (shapes.has(id))
      problems.push(`shapes_metadata.csv ${line}행: ${id}가 두 번 나옴`);
    shapes.set(id, shapeFeatures(cell));
  }
  return shapes;
}
type Shapes = ReturnType<typeof readShapes>;

function isDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(date.getTime()) &&
    date.toISOString().startsWith(value) // 2026-02-30이 3월로 넘어가는 경우
  );
}

function decimalCell({ cell, bad }: RowReader, column: HistoryColumn) {
  const value = cell(column);
  if (DECIMAL.test(value)) return new Decimal(value);
  bad(column, '0 이상의 수가 아님');
  return new Decimal(0);
}

/** 단위를 바꾼 값. 예측값은 RAG 비율의 분모라, 바꾼 뒤 0이 되면(0.008분 → 0초) 검색에서 조용히 빠진다 */
function converted(
  reader: RowReader,
  column: HistoryColumn,
  [factor, places, max]: [number, number, Decimal.Value],
) {
  const value = decimalCell(reader, column)
    .times(factor)
    .toDecimalPlaces(places, Decimal.ROUND_HALF_UP);
  const numeric = DECIMAL.test(reader.cell(column)); // 숫자가 아니면 decimalCell이 이미 알림
  if (numeric && column.startsWith('predicted') && value.lte(0))
    reader.bad(column, '0보다 커야 함 (초·mm³로 바꾼 값 기준)');
  if (value.gte(max)) reader.bad(column, '너무 큼');
  return value;
}
const TO_SECONDS: [number, number, Decimal.Value] = [60, 0, MAX_INT4 + 1];
const TO_MM3: [number, number, Decimal.Value] = [1000, 3, MAX_MM3];

function flagCell({ cell, bad }: RowReader, column: 'defect' | 'reprinted') {
  const value = cell(column);
  if (value !== '0' && value !== '1') bad(column, '0 또는 1이 아님');
  return value === '1';
}

function shapeCell({ cell, bad }: RowReader, shapes: Shapes) {
  const shapeRef = cell('shape_id');
  const features = shapes.get(shapeRef);
  if (shapeRef.length > 20) bad('shape_id', '20자 초과');
  else if (!shapes.has(shapeRef))
    bad('shape_id', `형상표에 ${shapeRef}가 없음`);
  else if (!features)
    bad('shape_id', `${shapeRef}의 형상 특징값이 비었거나 잘못됨`);
  return { shapeRef, features };
}

/** 이력 한 행을 검사하며 테이블 형식으로 바꾼다. 문제는 reader.bad로 모은다 */
function historyRow(reader: RowReader, shapes: Shapes): HistoryRow {
  const { cell, bad } = reader;
  const historyNo = cell('history_id');
  if (!historyNo || historyNo.length > 20) bad('history_id', '1~20자가 아님');
  const printedDate = cell('printed_date');
  if (!isDate(printedDate)) bad('printed_date', 'YYYY-MM-DD 날짜가 아님');
  const shape = shapeCell(reader, shapes);
  const materialCode = cell('material_code');
  if (!materialCode || materialCode.length > 32)
    bad('material_code', '1~32자가 아님');
  // 정책의 레이어당 시간 키('0.10')로 찾는 값이라 반올림하지 않는다
  const layer = cell('layer_height_mm');
  const layerOk = /^\d{1,2}(\.\d{1,2})?$/.test(layer) && Number(layer) > 0;
  if (!layerOk)
    bad('layer_height_mm', '0보다 크고 소수 2자리 이하인 수가 아님');
  const quantity = cell('quantity');
  const quantityOk =
    /^\d+$/.test(quantity) &&
    Number(quantity) >= 1 &&
    Number(quantity) <= MAX_INT4;
  if (!quantityOk) bad('quantity', '1 이상의 정수가 아님');
  const defectType = cell('defect_type');
  if (defectType.length > 40) bad('defect_type', '40자 초과');

  return {
    historyNo,
    printedDate: new Date(`${printedDate}T00:00:00Z`),
    ...shape,
    materialCode,
    layerHeightMm: new Decimal(layerOk ? layer : 0).toFixed(2),
    quantity: Number(quantity),
    predictedPrintSeconds: converted(
      reader,
      'predicted_print_min',
      TO_SECONDS,
    ).toNumber(),
    actualPrintSeconds: converted(
      reader,
      'actual_print_min',
      TO_SECONDS,
    ).toNumber(),
    predictedMaterialMm3: converted(
      reader,
      'predicted_material_ml',
      TO_MM3,
    ).toFixed(3),
    actualMaterialMm3: converted(reader, 'actual_material_ml', TO_MM3).toFixed(
      3,
    ),
    defect: flagCell(reader, 'defect'),
    defectType: defectType || null,
    reprinted: flagCell(reader, 'reprinted'),
  };
}

export function buildHistoryRows(
  historyCsv: string,
  shapesCsv: string,
): HistoryRow[] {
  const problems: string[] = [];
  const shapes = readShapes(shapesCsv, problems);
  const seen = new Set<string>();
  const rows = readTable(
    'print_history_dummy.csv',
    historyCsv,
    HISTORY_COLUMNS,
    problems,
  ).map(({ line, cell }) => {
    const bad = (column: string, reason: string) =>
      problems.push(`print_history_dummy.csv ${line}행 ${column}: ${reason}`);
    const row = historyRow({ cell, bad }, shapes);
    if (row.historyNo && seen.has(row.historyNo))
      bad('history_id', `${row.historyNo}가 두 번 나옴`);
    seen.add(row.historyNo);
    return row;
  });
  if (problems.length) throw new HistoryFileError(problems);
  return rows;
}
