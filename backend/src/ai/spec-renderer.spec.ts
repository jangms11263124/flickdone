import { spawnSync } from 'node:child_process';
import { SpecReadError } from './spec-document';
import { renderSpec } from './spec-renderer';
import { samplePdf } from '../../test/support/spec-documents';

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
// 개발 PC(Windows)에는 Poppler가 없을 수 있다. 배포 이미지·Linux에서만 실제 변환을 시험한다
const poppler = spawnSync('pdftoppm', ['-v']).error === undefined;
const withPoppler = poppler ? it : it.skip;

async function code(work: Promise<unknown>) {
  try {
    await work;
  } catch (error) {
    return error instanceof SpecReadError ? error.code : String(error);
  }
  return 'NO_ERROR';
}

describe('사양서 쪽 이미지', () => {
  it('PNG·JPG는 그대로 1쪽 data URL이다', async () => {
    const images = await renderSpec(PNG);
    expect(images).toEqual([
      { page: 1, dataUrl: 'data:image/png;base64,' + PNG.toString('base64') },
    ]);
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]);
    expect((await renderSpec(jpg))[0]!.dataUrl).toMatch(
      /^data:image\/jpeg;base64,/,
    );
  });

  it('형식·크기가 맞지 않으면 읽지 않는다', async () => {
    expect(await code(renderSpec(Buffer.from('<html></html>')))).toBe(
      'SPEC_UNSUPPORTED_FORMAT',
    );
    const large = Buffer.concat([PNG, Buffer.alloc(20 * 1024 * 1024)]);
    expect(await code(renderSpec(large))).toBe('SPEC_TOO_LARGE');
  });

  withPoppler('PDF는 쪽마다 PNG가 되고 8쪽을 넘으면 거절한다', async () => {
    const images = await renderSpec(samplePdf(['Material PLA', 'Qty 3']));
    expect(images.map((image) => image.page)).toEqual([1, 2]);
    for (const image of images)
      expect(
        Buffer.from(image.dataUrl.split(',')[1]!, 'base64')
          .subarray(1, 4)
          .toString(),
      ).toBe('PNG');
    expect(
      await code(renderSpec(samplePdf(Array.from({ length: 9 }, () => 'p')))),
    ).toBe('SPEC_PAGE_LIMIT');
  });

  withPoppler('깨진 PDF는 읽지 못함으로 끝난다', async () => {
    expect(await code(renderSpec(Buffer.from('%PDF-1.4\n깨진 파일')))).toBe(
      'SPEC_UNREADABLE',
    );
  });
});
