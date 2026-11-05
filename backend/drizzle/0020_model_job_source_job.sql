ALTER TABLE "model_jobs" DROP CONSTRAINT "model_jobs_source_kind";--> statement-breakpoint
ALTER TABLE "model_jobs" ADD COLUMN "source_job_id" uuid;--> statement-breakpoint
ALTER TABLE "model_jobs" ADD CONSTRAINT "model_jobs_source_job_id_model_jobs_id_fk" FOREIGN KEY ("source_job_id") REFERENCES "public"."model_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_jobs" ADD CONSTRAINT "model_jobs_one_source" CHECK ("model_jobs"."source_file_id" IS NULL OR "model_jobs"."source_job_id" IS NULL);--> statement-breakpoint
ALTER TABLE "model_jobs" ADD CONSTRAINT "model_jobs_source_kind" CHECK (("model_jobs"."kind" = 'GENERATE') = ("model_jobs"."source_file_id" IS NULL AND "model_jobs"."source_job_id" IS NULL));