import { renderPdf } from './pdf-renderer';

describe('renderPdf', () => {
  it.each([
    ['직인 없음', undefined],
    ['직인이 이미지가 아닌 경로', __filename],
  ])('%s일 때 로고를 넣어 PDF를 만든다', async (_, seal) => {
    const pdf = await renderPdf({
      title: '견적서',
      number: 'Q-260101-0001',
      meta: [['상태', '견적 완료']],
      columns: [{ title: '품목' }, { title: '금액', width: 80 }],
      rows: [['파일.stl', '1,000원']],
      totals: [['합계', '1,000원']],
      notes: [],
      seal,
    });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  });
});
