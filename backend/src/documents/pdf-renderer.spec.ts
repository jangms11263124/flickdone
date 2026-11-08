import { renderPdf } from './pdf-renderer';

describe('renderPdf', () => {
  it('직인 경로가 이미지가 아니어도 직인만 빼고 PDF를 만든다', async () => {
    const pdf = await renderPdf({
      title: '견적서',
      number: 'Q-260101-0001',
      meta: [['상태', '견적 완료']],
      columns: [{ title: '품목' }, { title: '금액', width: 80 }],
      rows: [['파일.stl', '1,000원']],
      totals: [['합계', '1,000원']],
      notes: [],
      seal: __filename, // .ts 파일
    });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  });
});
