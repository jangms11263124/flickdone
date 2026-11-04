import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  MAX_SPEC_BYTES,
  MAX_SPEC_PAGES,
  SpecReadError,
  specFormat,
  type SpecImage,
} from './spec-document';

const run = promisify(execFile);
// 시제품(ai_mvp)과 같은 해상도. 긴 변 1800px이면 A4 본문 글자를 VLM이 읽는다
const PAGE_LONG_EDGE_PX = '1800';

/**
 * 사양서 원본을 VLM에 보낼 쪽 이미지로 바꾼다. PDF는 Poppler(`pdfinfo`·`pdftoppm`)를
 * 별도 프로세스로 실행한다(BE 이미지에 poppler-utils 설치). 이미지 파일은 그대로 1쪽이다.
 * 파일·이미지는 임시 폴더에만 두고 끝나면 지운다. 외부로 보내지 않는다.
 */
export async function renderSpec(bytes: Buffer): Promise<SpecImage[]> {
  if (bytes.length > MAX_SPEC_BYTES) throw new SpecReadError('SPEC_TOO_LARGE');
  const format = specFormat(bytes);
  if (!format) throw new SpecReadError('SPEC_UNSUPPORTED_FORMAT');
  if (format !== 'PDF')
    return [
      {
        page: 1,
        dataUrl: `data:image/${format === 'PNG' ? 'png' : 'jpeg'};base64,${bytes.toString('base64')}`,
      },
    ];
  const dir = await mkdtemp(join(tmpdir(), 'spec-'));
  try {
    const source = join(dir, 'source.pdf');
    await writeFile(source, bytes);
    let pages: number;
    try {
      const info = await run('pdfinfo', [source], {
        windowsHide: true,
        timeout: 10000,
        maxBuffer: 1024 * 1024,
      });
      pages = Number(/^Pages:\s+(\d+)/m.exec(info.stdout)?.[1]);
    } catch {
      throw new SpecReadError('SPEC_UNREADABLE');
    }
    if (!Number.isInteger(pages) || pages < 1)
      throw new SpecReadError('SPEC_UNREADABLE');
    if (pages > MAX_SPEC_PAGES) throw new SpecReadError('SPEC_PAGE_LIMIT');
    try {
      await run(
        'pdftoppm',
        [
          '-f',
          '1',
          '-l',
          String(pages),
          '-scale-to',
          PAGE_LONG_EDGE_PX,
          '-png',
          source,
          join(dir, 'page'),
        ],
        { windowsHide: true, timeout: 25000, maxBuffer: 1024 * 1024 },
      );
    } catch {
      throw new SpecReadError('SPEC_UNREADABLE');
    }
    const images: SpecImage[] = [];
    for (let page = 1; page <= pages; page++) {
      // pdftoppm은 쪽 수 자릿수만큼 0을 채운다(page-1.png, page-01.png …)
      const name = `page-${String(page).padStart(String(pages).length, '0')}.png`;
      const png = await readFile(join(dir, name)).catch(() => {
        throw new SpecReadError('SPEC_UNREADABLE');
      });
      images.push({
        page,
        dataUrl: 'data:image/png;base64,' + png.toString('base64'),
      });
    }
    return images;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
