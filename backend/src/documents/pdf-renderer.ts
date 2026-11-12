import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import PDFDocument from 'pdfkit';

/** 표 한 칸. width가 없으면 남은 폭을 쓴다 */
export type PdfColumn = {
  title: string;
  width?: number;
  align?: 'left' | 'center' | 'right';
};
/** 표 한 칸. 줄 목록이면 한 쪽에 다 안 들어갈 때 줄 단위로 다음 쪽에 이어 그린다 */
export type PdfCell = string | string[];
/** 견적서·주문서 한 장의 내용. 값은 화면에 보일 글자 그대로 (금액·날짜 서식은 만드는 쪽) */
export type PdfModel = {
  title: string;
  number: string;
  meta: [string, string][];
  columns: PdfColumn[];
  /** 첫 칸(번호)은 이어 그린 쪽에도 다시 쓴다 */
  rows: PdfCell[][];
  totals: [string, string][];
  notes: string[];
  /** 직인 이미지 파일 경로. 오른쪽 위에 그린다 */
  seal?: string | undefined;
  logo?: boolean;
};

// 나눔고딕(SIL OFL 1.1, assets/OFL.txt). 서버 이미지에 한글 글꼴이 없어 파일을 함께 둔다
const REGULAR = join(__dirname, 'assets', 'NanumGothic-Regular.ttf');
const BOLD = join(__dirname, 'assets', 'NanumGothic-Bold.ttf');
const MARGIN = 40;
const FOOTER = 24;
const PAD = 4;
const LINE = '#999999';
const LOGO_PATH = readFileSync(
  join(__dirname, 'assets', 'flickdone-logo.path'),
  'utf8',
);

export function renderPdf(model: PdfModel): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margin: MARGIN,
    bufferPages: true,
    info: { Title: `${model.title} ${model.number}`, Creator: 'flickdone' },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  doc.registerFont('regular', REGULAR);
  doc.registerFont('bold', BOLD);
  // 나눔고딕은 기본 줄 간격(0)이면 위아래 줄이 붙어 보인다
  doc.lineGap(3);

  const left = MARGIN;
  const width = doc.page.width - MARGIN * 2;
  const bottom = () => doc.page.height - MARGIN - FOOTER;

  doc.font('bold').fontSize(20).text(model.title, left, MARGIN);
  if (model.logo) {
    doc
      .save()
      .translate(left + width - 66, MARGIN - 4)
      .scale(66 / 458.125)
      .path(LOGO_PATH)
      .fill('#111111', 'even-odd')
      .restore();
  } else
    doc
      .font('regular')
      .fontSize(9)
      .text('flickdone', left, MARGIN + 6, {
        width,
        align: 'right',
      });
  doc
    .font('regular')
    .fontSize(11)
    .text(model.number, left, MARGIN + (model.logo ? 48 : 32));
  doc.moveDown(0.8).fontSize(9);
  if (model.seal) {
    const size = 56;
    const sealTop = MARGIN + (model.logo ? 56 : 18);
    try {
      doc.image(model.seal, left + width - size, sealTop, {
        fit: [size, size],
      });
      doc.y = Math.max(doc.y, sealTop + size + 6); // 메타 줄이 직인 밑에서 시작
    } catch {
      // 이미지가 아닌 파일(경로 실수 등)이면 직인만 빼고 문서는 만든다
    }
  }
  for (const [label, value] of model.meta) {
    const y = doc.y;
    doc.font('bold').text(label, left, y, { width: 80 });
    doc.font('regular').text(value, left + 80, y, { width: width - 80 });
  }
  doc.moveDown(1);

  const fixed = model.columns.reduce((sum, c) => sum + (c.width ?? 0), 0);
  const free = model.columns.filter((c) => c.width === undefined).length;
  const widths = model.columns.map(
    (c) => c.width ?? (width - fixed) / Math.max(free, 1),
  );
  const titles = model.columns.map((c) => c.title);
  const heightOf = (cells: string[]) =>
    Math.max(
      ...cells.map((cell, i) =>
        doc.heightOfString(cell, { width: widths[i]! - PAD * 2 }),
      ),
    ) +
    PAD * 2;
  /** 칸들을 지금 위치에 그리고 내려간다. 행이 끝날 때만 밑줄 */
  const drawCells = (cells: string[], bold: boolean, underline: boolean) => {
    doc.font(bold ? 'bold' : 'regular').fontSize(8.5);
    const y = doc.y;
    const height = heightOf(cells);
    let x = left;
    cells.forEach((cell, i) => {
      doc.text(cell, x + PAD, y + PAD, {
        width: widths[i]! - PAD * 2,
        align: model.columns[i]?.align ?? 'left',
      });
      x += widths[i]!;
    });
    if (underline)
      doc
        .moveTo(left, y + height)
        .lineTo(left + width, y + height)
        .strokeColor(LINE)
        .lineWidth(bold ? 1 : 0.5)
        .stroke();
    doc.x = left;
    doc.y = y + height;
  };
  let pageEmpty = true; // 이 쪽에 품목 행이 아직 없음
  const newPage = () => {
    doc.addPage();
    // 쪽이 넘어가도 열 제목을 다시 그린다
    drawCells(titles, true, true);
    pageEmpty = true;
  };
  const drawRow = (cells: PdfCell[]) => {
    // 칸마다 줄 목록으로 다룬다. 첫 칸(번호)은 이어 그린 쪽에도 다시 쓴다
    let rest = cells.map((cell) => (Array.isArray(cell) ? cell : [cell]));
    const first = rest[0] ?? [];
    const part = (n?: number) =>
      rest.map((lines) => lines.slice(0, n ?? lines.length).join('\n'));
    for (;;) {
      doc.font('regular').fontSize(8.5); // 새 쪽의 표 제목이 굵은 글꼴로 바꿔 둔다
      const room = bottom() - doc.y;
      const whole = part();
      const lines = Math.max(...rest.map((cell) => cell.length));
      // 다 들어가거나, 더 나눌 수 없으면 그대로 그린다
      if (heightOf(whole) <= room || (lines <= 1 && pageEmpty)) {
        drawCells(whole, false, true);
        pageEmpty = false;
        return;
      }
      // 새 쪽에 통째로 들어가면 넘긴다
      if (!pageEmpty && heightOf(whole) <= bottom() - MARGIN - headerHeight) {
        newPage();
        continue;
      }
      // 한 쪽보다 긴 행: 들어가는 만큼 줄을 그리고 나머지는 다음 쪽에 이어 그린다
      let fit = lines - 1;
      while (fit > 1 && heightOf(part(fit)) > room) fit--;
      if (heightOf(part(fit)) > room && !pageEmpty) {
        newPage();
        continue;
      }
      drawCells(part(fit), false, false);
      rest = rest.map((cell, i) => (i === 0 ? first : cell.slice(fit)));
      newPage();
    }
  };
  drawCells(titles, true, true);
  const headerHeight = heightOf(titles); // 굵은 글꼴로 잰 표 제목 줄 높이 (쪽마다 같다)
  for (const row of model.rows) drawRow(row);

  doc.moveDown(1);
  if (doc.y + model.totals.length * 16 > bottom()) doc.addPage();
  model.totals.forEach(([label, value], i) => {
    const y = doc.y;
    const last = i === model.totals.length - 1;
    doc.font(last ? 'bold' : 'regular').fontSize(last ? 11 : 9.5);
    doc.text(label, left + width - 260, y, { width: 150 });
    doc.text(value, left + width - 110, y, { width: 110, align: 'right' });
    doc.moveDown(0.3);
  });
  doc.moveDown(1).font('regular').fontSize(8.5);
  for (const note of model.notes) {
    if (doc.y + 14 > bottom()) doc.addPage();
    doc.text(`· ${note}`, left, doc.y, { width });
  }

  const { start, count } = doc.bufferedPageRange();
  for (let i = start; i < start + count; i++) {
    doc.switchToPage(i);
    // 아래 여백에 쓰면 pdfkit이 새 쪽을 만들므로 여백을 잠시 0으로 둔다
    const margin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc
      .font('regular')
      .fontSize(8)
      .text(
        `${model.title} ${model.number}  ·  ${i - start + 1} / ${count}`,
        left,
        doc.page.height - MARGIN,
        { width, align: 'center' },
      );
    doc.page.margins.bottom = margin;
  }
  doc.end();
  return done;
}
