# 로컬 DB 실행

PostgreSQL 16 + pgvector 0.8.7을 사용합니다.
Docker 엔진이 실행 중이어야 합니다.

## 최초 설정

1. `infra/local/.env.example`을 같은 폴더에 `.env`로 복사합니다.
   기존 `.env`가 있다면 유지합니다.
2. DB 이름·계정·비밀번호를 입력합니다.
   실제 비밀번호는 `.env.example`에 넣지 않습니다.

## 실행

프로젝트 루트에서 폴더를 이동하고 설정을 검사합니다.

```powershell
cd infra/local
docker compose config --quiet
```

설정 검사에 오류가 없으면 DB를 실행합니다.

```powershell
docker compose up -d --wait --wait-timeout 120
docker compose ps
```

실행 후 `healthy` 상태를 확인합니다.

- 접속 주소: `127.0.0.1:5432`
- DB 이름·계정·비밀번호: `.env` 참고

## 종료

`infra/local`에서 실행합니다.

```powershell
docker compose down
```

DB 데이터는 볼륨에 유지됩니다.
`docker compose down -v`는 데이터까지 삭제하므로 주의합니다.

## 참고

- `.env`는 Git에 포함하지 않습니다.
- `init/01-extensions.sql`은 최초 DB 생성 시에만 실행됩니다.
- 기존 DB의 계정·비밀번호는 `.env` 수정만으로 변경되지 않습니다.
