module.exports = {
  extends: ['@commitlint/config-conventional'],
  rules: {
    // 한글·고유명사(README 등)로 시작하는 설명 허용
    'subject-case': [0],
    // scope는 영역 이름만. 1 = 경고. 팀 합의 후 2(오류)로 올릴 수 있음
    'scope-enum': [1, 'always', ['fe', 'be', 'ai', 'infra', 'docs', 'ci', 'deps', 'release']],
    // 제목 72자 이내
    'header-max-length': [2, 'always', 72],
  },
};