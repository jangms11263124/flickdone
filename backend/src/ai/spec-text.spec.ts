import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PopplerSpecTextExtractor, textPages } from './spec-text';
import { samplePdf } from '../../test/support/spec-documents';

const samples = resolve(__dirname, '../../test/support/spec-samples');
const sample = (name: string) => readFileSync(resolve(samples, name));
// 개발 PC(Windows)에는 Poppler가 없을 수 있다. 배포 이미지·Linux에서만 실제 추출을 시험한다
const poppler = spawnSync('pdfinfo', ['-v']).error === undefined;
const withPoppler = poppler ? it : it.skip;
const extractor = new PopplerSpecTextExtractor();

describe('사양서 글 뽑기 (2차 QA 39)', () => {
  it('PNG·JPG·모르는 형식은 Poppler를 부르지 않고 글 없음', async () => {
    expect(await extractor.extract(sample('s01-basic.png'))).toEqual({
      status: 'NO_TEXT',
      format: 'PNG',
      reason: 'SPEC_NOT_TEXT_PDF',
    });
    expect(await extractor.extract(Buffer.from('<html>'))).toMatchObject({
      status: 'NO_TEXT',
      reason: 'SPEC_UNSUPPORTED_FORMAT',
    });
  });

  it('쪽마다 글자가 거의 없으면 스캔으로 보고 글 없음', () => {
    expect(textPages('\f \f', 2)).toEqual({
      status: 'NO_TEXT',
      format: 'PDF',
      reason: 'SPEC_NO_TEXT',
    });
  });

  withPoppler(
    '글자 PDF는 쪽마다 글을 돌려주고, 시험 자료(.txt)와 같다',
    async () => {
      for (const name of ['t01-label', 't02-file-table', 't03-three-pages']) {
        const text = await extractor.extract(sample(`${name}.pdf`));
        expect(text.status).toBe('TEXT');
        if (text.status === 'TEXT')
          expect(text.pages.join('\f')).toBe(
            readFileSync(resolve(samples, `${name}.txt`), 'utf8')
              .replaceAll('\r\n', '\n')
              .split('\f')
              .slice(0, text.pages.length)
              .join('\f'),
          );
      }
    },
  );

  withPoppler('이미지만 든 PDF · 8쪽 초과 · 깨진 PDF는 글 없음', async () => {
    expect(await extractor.extract(sample('s08-two-pages.pdf'))).toEqual({
      status: 'NO_TEXT',
      format: 'PDF',
      reason: 'SPEC_NO_TEXT',
    });
    expect(
      await extractor.extract(samplePdf(Array.from({ length: 9 }, () => 'p'))),
    ).toMatchObject({ status: 'NO_TEXT', reason: 'SPEC_PAGE_LIMIT' });
    expect(
      await extractor.extract(Buffer.from('%PDF-1.4\n깨진 파일')),
    ).toMatchObject({ status: 'NO_TEXT', reason: 'SPEC_UNREADABLE' });
  });
});
