-- 컨테이너 첫 기동 때만 실행된다. ERD 3.1 임베딩(pgvector)과 UUID 생성에 필요한 확장.
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
