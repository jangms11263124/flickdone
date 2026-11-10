import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PrivacyConsent } from './privacy-consent';

describe('PrivacyConsent', () => {
  it('보기 버튼 이름은 기본으로 가입의 개인정보 고지다', () => {
    const html = renderToStaticMarkup(
      <PrivacyConsent>
        <span>동의</span>
      </PrivacyConsent>,
    );

    expect(html).toContain('aria-label="개인정보 수집 · 이용 내용 보기"');
  });

  it('label을 주면 그 고지 이름으로 읽힌다 (주문의 배송 정보)', () => {
    const html = renderToStaticMarkup(
      <PrivacyConsent
        items={[{ term: '수집 항목', detail: '받는 분 이름, 연락처' }]}
        label="배송 정보 수집 · 이용 내용 보기"
      >
        <span>동의</span>
      </PrivacyConsent>,
    );

    expect(html).toContain('aria-label="배송 정보 수집 · 이용 내용 보기"');
    expect(html).not.toContain('개인정보 수집 · 이용 내용 보기');
  });
});
