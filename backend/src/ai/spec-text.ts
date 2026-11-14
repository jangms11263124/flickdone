import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Injectable } from '@nestjs/common';
import {
  MAX_SPEC_BYTES,
  MAX_SPEC_PAGES,
  SpecReadError,
  specFormat,
} from './spec-document';

const run = promisify(execFile);
// 글자 층이 이보다 적으면 스캔·사진 PDF로 본다(쪽마다 공백 뺀 글자 수)
const MIN_CHARS_PER_PAGE = 10;

export type SpecText =
  | { status: 'TEXT'; format: 'PDF'; pages: string[] }
  | { status: 'NO_TEXT'; format: string; reason: string };

/**
 * 사양서 원본 → 쪽별 글 (2차 QA 39). 글자 층이 있는 PDF만 읽는다. PNG·JPG·스캔 PDF는 NO_TEXT로 돌려
 * 조건을 넣지 않는다(고객이 고른다, OCR은 다음 단계). 시험에서 바꿔 끼울 수 있게 클래스로 둔다.
 */
export abstract class SpecTextExtractor {
  abstract extract(bytes: Buffer): Promise<SpecText>;
}

/**
 * Poppler(`pdfinfo`·`pdftotext -layout`)를 별도 프로세스로 실행한다(BE 이미지의 poppler-utils).
 * 파일은 임시 폴더에만 두고 끝나면 지운다. 글자 PDF 한 건은 수십 ms다(11/14 실측 8~11ms).
 */
@Injectable()
export class PopplerSpecTextExtractor extends SpecTextExtractor {
  async extract(bytes: Buffer): Promise<SpecText> {
    const format = specFormat(bytes);
    if (bytes.length > MAX_SPEC_BYTES)
      return {
        status: 'NO_TEXT',
        format: format ?? 'UNKNOWN',
        reason: 'SPEC_TOO_LARGE',
      };
    if (format !== 'PDF')
      return {
        status: 'NO_TEXT',
        format: format ?? 'UNKNOWN',
        reason: format ? 'SPEC_NOT_TEXT_PDF' : 'SPEC_UNSUPPORTED_FORMAT',
      };
    const dir = await mkdtemp(join(tmpdir(), 'spec-text-'));
    try {
      const source = join(dir, 'source.pdf');
      await writeFile(source, bytes);
      const pages = await pageCount(source);
      if (pages > MAX_SPEC_PAGES)
        return { status: 'NO_TEXT', format, reason: 'SPEC_PAGE_LIMIT' };
      let stdout: string;
      try {
        ({ stdout } = await run(
          'pdftotext',
          ['-layout', '-enc', 'UTF-8', '-l', String(pages), source, '-'],
          { windowsHide: true, timeout: 5000, maxBuffer: 4 * 1024 * 1024 },
        ));
      } catch {
        throw new SpecReadError('SPEC_UNREADABLE');
      }
      return textPages(stdout, pages);
    } catch (error) {
      return {
        status: 'NO_TEXT',
        format,
        reason: error instanceof SpecReadError ? error.code : 'SPEC_UNREADABLE',
      };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

async function pageCount(source: string) {
  try {
    const info = await run('pdfinfo', [source], {
      windowsHide: true,
      timeout: 5000,
      maxBuffer: 1024 * 1024,
    });
    const pages = Number(/^Pages:\s+(\d+)/m.exec(info.stdout)?.[1]);
    if (Number.isInteger(pages) && pages >= 1) return pages;
  } catch {
    // 아래에서 읽지 못함으로 돌려준다
  }
  throw new SpecReadError('SPEC_UNREADABLE');
}

/** pdftotext 출력(쪽마다 \f로 나뉨)을 쪽 글 목록으로. 글자 층이 거의 없으면 NO_TEXT */
export function textPages(stdout: string, pages: number): SpecText {
  const split = stdout.split('\f').slice(0, pages);
  const chars = split.join('').replace(/\s/g, '').length;
  if (chars < MIN_CHARS_PER_PAGE * pages)
    return { status: 'NO_TEXT', format: 'PDF', reason: 'SPEC_NO_TEXT' };
  return { status: 'TEXT', format: 'PDF', pages: split };
}
