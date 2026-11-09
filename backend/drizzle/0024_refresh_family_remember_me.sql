ALTER TABLE "refresh_families" ADD COLUMN "remember_me" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- 이 칸이 생기기 전 로그인은 모두 14일 유지였다. 배포 뒤 다음 갱신에서 1일 세션으로 바뀌지 않게 기존 묶음은 true
UPDATE "refresh_families" SET "remember_me" = true;