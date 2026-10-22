// 테스트용: renderToStaticMarkup 결과(HTML 문자열)에서 처음 나오는 <tag ...>의 속성 값을 읽는다
export function attrsOf(html: string, tag: string) {
  const open = new RegExp(String.raw`<${tag}\b[^>]*>`).exec(html)?.[0] ?? '';
  return (name: string): string | undefined =>
    new RegExp(String.raw`\s${name}="([^"]*)"`).exec(open)?.[1];
}
