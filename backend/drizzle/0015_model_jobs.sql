CREATE TYPE "public"."model_job_kind" AS ENUM('GENERATE', 'SHAPE_EDIT', 'PRECISE_EDIT');--> statement-breakpoint
CREATE TYPE "public"."model_job_status" AS ENUM('WAITING_GPU', 'GPU_RUNNING', 'WAITING_CPU', 'CPU_RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELED');--> statement-breakpoint
CREATE TABLE "model_jobs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_id" varchar(24) NOT NULL,
	"customer_id" uuid NOT NULL,
	"kind" "model_job_kind" NOT NULL,
	"source_file_id" uuid,
	"interpretation_id" varchar(64),
	"plan" jsonb NOT NULL,
	"output" jsonb NOT NULL,
	"status" "model_job_status" NOT NULL,
	"stage" varchar(32),
	"attempt_id" uuid,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_until" timestamp with time zone,
	"gpu_output" jsonb,
	"result" jsonb,
	"failure" jsonb,
	"result_file_id" uuid,
	"job_deadline_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "model_jobs_publicId_unique" UNIQUE("public_id"),
	CONSTRAINT "model_jobs_source_kind" CHECK (("model_jobs"."kind" = 'GENERATE') = ("model_jobs"."source_file_id" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "model_jobs" ADD CONSTRAINT "model_jobs_customer_id_users_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_jobs" ADD CONSTRAINT "model_jobs_source_file_id_uploaded_files_id_fk" FOREIGN KEY ("source_file_id") REFERENCES "public"."uploaded_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_jobs" ADD CONSTRAINT "model_jobs_result_file_id_uploaded_files_id_fk" FOREIGN KEY ("result_file_id") REFERENCES "public"."uploaded_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "model_jobs_active_customer_uq" ON "model_jobs" USING btree ("customer_id") WHERE "model_jobs"."status" NOT IN ('SUCCEEDED', 'FAILED', 'CANCELED');--> statement-breakpoint
CREATE INDEX "model_jobs_customer_created_idx" ON "model_jobs" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE INDEX "model_jobs_waiting_gpu_idx" ON "model_jobs" USING btree ("created_at") WHERE "model_jobs"."status" = 'WAITING_GPU';