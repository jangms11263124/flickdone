/** 내일 날짜 (YYYY-MM-DD, 이 기기 시간대). 희망 수령일은 내일부터 고른다 */
export function tomorrow() {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
