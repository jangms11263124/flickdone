// 디자인 토큰 원본(src/styles/tokens.json)의 색 조합 대비를 테마마다 검사하고, 통과하면 tokens.css를 쓴다.
// 디자인 시스템 패키지(design-system-samsung)의 tools/build_tokens.py를 옮긴 것. 실행: pnpm --filter frontend tokens
import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';

const STYLES = new URL('../src/styles/', import.meta.url);
const data = JSON.parse(readFileSync(new URL('tokens.json', STYLES), 'utf8'));
const ALIAS = /^\{([A-Za-z0-9_.-]+)\}$/;

// "{다른-토큰}" 별칭은 var()로 내보내 테마가 바뀌면 함께 따라가게 한다
const cssValue = (group, value) => {
  const match = ALIAS.exec(String(value));
  return match ? `var(--sf-${group}-${match[1]})` : value;
};

const css = [
  '/* Generated from tokens.json by scripts/build-tokens.mjs */',
  ':root {',
];
const groups = [
  'color',
  'font',
  'space',
  'radius',
  'type',
  'weight',
  'line',
  'size',
  'motion',
  'shadow',
];
for (const group of groups) {
  for (const [name, value] of Object.entries(data[group])) {
    css.push(`  --sf-${group}-${name}: ${cssValue(group, value)};`);
  }
}
for (const [hue, steps] of Object.entries(data.palette ?? {})) {
  for (const [step, value] of Object.entries(steps)) {
    css.push(`  --sf-palette-${hue}-${step}: ${value};`);
  }
}
css.push('}');
for (const [theme, values] of Object.entries(data.themes ?? {})) {
  css.push(`[data-theme="${theme}"] {`);
  for (const [name, value] of Object.entries(values)) {
    css.push(`  --sf-color-${name}: ${cssValue('color', value)};`);
  }
  // var() 별칭은 선언한 자리에서 풀리므로, 테마 블록에도 다시 선언해야 다크 값을 따라간다
  for (const [name, value] of Object.entries(data.color)) {
    if (!(name in values) && ALIAS.test(String(value))) {
      css.push(`  --sf-color-${name}: ${cssValue('color', value)};`);
    }
  }
  css.push('}');
}
css.push('@media print { .sf-app {');
for (const [name, value] of Object.entries(data.color)) {
  css.push(`  --sf-color-${name}: ${cssValue('color', value)};`);
}
css.push('} }');

// WCAG 상대 휘도. 8자리 색(#RRGGBBAA)은 알파를 무시한다
const HEX = /^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/;
const luminance = (hex, name) => {
  // 다른 형식(#fff, rgb() 등)은 NaN이 되어 검사를 그냥 통과하므로 막는다
  if (!HEX.test(hex)) {
    throw new Error(
      `${name}: 대비 검사는 #RRGGBB(AA) 색만 읽는다 (받은 값: ${hex})`,
    );
  }
  const [r, g, b] = [1, 3, 5]
    .map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const resolve = (colors, name, depth = 0) => {
  const value = colors[name];
  const match = ALIAS.exec(String(value));
  if (!match) return value;
  if (depth > 8) throw new Error(`alias loop at ${name}`);
  return resolve(colors, match[1], depth + 1);
};

const themes = {
  light: data.color,
  ...Object.fromEntries(
    Object.entries(data.themes ?? {}).map(([name, values]) => [
      name,
      { ...data.color, ...values },
    ]),
  ),
};
const failed = [];
let checked = 0;
for (const [theme, colors] of Object.entries(themes)) {
  for (const pair of data.contrastPairs) {
    const [hi, lo] = [pair.foreground, pair.background]
      .map((name) => luminance(resolve(colors, name), `${theme}.${name}`))
      .sort((a, b) => b - a);
    const ratio = (hi + 0.05) / (lo + 0.05);
    checked += 1;
    if (ratio < pair.minimum) {
      failed.push({ theme, ...pair, ratio: Number(ratio.toFixed(3)) });
    }
  }
}
console.log(
  `${checked} color pairs checked; all passed: ${failed.length === 0}`,
);
if (failed.length > 0) {
  console.table(failed);
  console.error('대비 검사에 실패해 tokens.css를 쓰지 않았다');
  process.exit(1);
}
writeFileSync(new URL('tokens.css', STYLES), `${css.join('\n')}\n`);
