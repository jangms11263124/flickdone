// e2e 테스트 전용: .env에 JWT_SECRET이 없어도 앱이 뜨게 테스트 값을 넣는다 (실제 실행에는 쓰지 않음)
process.env.JWT_SECRET ||= 'e2e-test-only-secret-0123456789abcdef';
