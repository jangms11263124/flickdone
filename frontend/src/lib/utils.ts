import { createCn } from 'cn/config';

/**
 * 클래스 합치기(clsx + tailwind-merge). 디자인 토큰 이름(globals.css @theme)을 알려 준다.
 * 모르면 text-label(글자 크기)과 text-foreground(색)를 같은 종류로 보고 앞의 것을 지운다.
 * globals.css에 토큰 이름을 더하면 여기에도 더한다 (utils.test.ts가 확인)
 */
export const cn = createCn({
  extend: {
    theme: {
      font: ['filename'],
      text: [
        'display',
        'page',
        'section',
        'title',
        'body',
        'label',
        'caption',
        'price',
      ],
      radius: ['badge', 'field', 'card', 'stage', 'dialog', 'board', 'button'],
      shadow: ['surface', 'dialog'],
      container: ['content'],
    },
  },
});
