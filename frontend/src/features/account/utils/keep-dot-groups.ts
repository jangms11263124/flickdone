/**
 * 가운뎃점(' · ')으로 이은 낱말을 한 덩이로 붙여 줄 끝이 '견적 ·'처럼 점으로 끝나지 않게 한다.
 * 점 앞뒤 공백을 줄바꿈 없는 공백으로 바꾼다. 화면 읽기 · 복사에는 띄어 쓴 글 그대로다
 */
export function keepDotGroups(text: string): string {
  return text.replaceAll(' · ', ' · ');
}
