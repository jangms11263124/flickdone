import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { ROOT } from './assets.js';
import { AppError, type SpecImage } from './contracts.js';

const run = promisify(execFile);
export async function prepareSpec(
  fileName: string,
  base64: string,
): Promise<{ fileId: string; images: SpecImage[] }> {
  if (
    typeof fileName !== 'string' ||
    typeof base64 !== 'string' ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)
  )
    throw new AppError(
      400,
      'VALIDATION_FAILED',
      '사양서 파일 형식을 확인해주세요.',
    );
  const bytes = Buffer.from(base64, 'base64');
  if (!bytes.length || bytes.length > 20 * 1024 * 1024)
    throw new AppError(
      413,
      'FILE_TOO_LARGE',
      '이 연결 예제는 사양서 20MB까지 지원합니다.',
    );
  const isPdf = bytes.subarray(0, 5).toString() === '%PDF-';
  const isPng = bytes
    .subarray(0, 8)
    .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const isJpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (!isPdf && !isPng && !isJpeg)
    throw new AppError(
      400,
      'UNSUPPORTED_FILE_FORMAT',
      'PDF·PNG·JPG 파일을 선택해주세요.',
    );
  const fileId = 'fil_spec_' + randomUUID();
  const dir = resolve(ROOT, 'data/specs', fileId);
  await mkdir(dir, { recursive: true });
  let sourceName = 'source.jpg';
  if (isPdf) sourceName = 'source.pdf';
  else if (isPng) sourceName = 'source.png';
  const path = resolve(dir, sourceName);
  await writeFile(path, bytes);
  if (!isPdf)
    return {
      fileId,
      images: [
        {
          page: 1,
          dataUrl: `data:image/${isPng ? 'png' : 'jpeg'};base64,${bytes.toString('base64')}`,
        },
      ],
    };
  try {
    const info = await run('pdfinfo', [path], {
      windowsHide: true,
      timeout: 10000,
      maxBuffer: 1024 * 1024,
    });
    const pages = Number(info.stdout.match(/^Pages:\s+(\d+)/m)?.[1]);
    if (!Number.isInteger(pages) || pages < 1 || pages > 8)
      throw new AppError(
        400,
        'SPEC_PAGE_LIMIT',
        'PDF는 1~8쪽만 지원합니다. 더 긴 문서는 나눠서 올려주세요.',
      );
    const prefix = resolve(dir, 'page');
    await run(
      'pdftoppm',
      [
        '-f',
        '1',
        '-l',
        String(pages),
        '-scale-to',
        '1800',
        '-png',
        path,
        prefix,
      ],
      { windowsHide: true, timeout: 25000, maxBuffer: 1024 * 1024 },
    );
    const images: SpecImage[] = [];
    for (let page = 1; page <= pages; page++) {
      const file = resolve(
        dir,
        `page-${String(page).padStart(String(pages).length, '0')}.png`,
      );
      images.push({
        page,
        dataUrl:
          'data:image/png;base64,' + (await readFile(file)).toString('base64'),
      });
    }
    return { fileId, images };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(
      422,
      'SPEC_UNREADABLE',
      'PDF를 읽을 수 없습니다. 암호·파일 상태와 Poppler 설치를 확인해주세요.',
    );
  }
}
