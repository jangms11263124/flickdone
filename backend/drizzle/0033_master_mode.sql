CREATE TABLE "master_mode_settings" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"delay_seconds" integer DEFAULT 60 NOT NULL,
	"subject_ko" varchar(40),
	"customer_ids" uuid[] DEFAULT '{}' NOT NULL,
	"source_file_id" uuid,
	"preview_key" varchar(64),
	"model_name" varchar(255),
	"mesh" jsonb,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "master_mode_settings_single_row" CHECK ("master_mode_settings"."id" = 1)
);
--> statement-breakpoint
ALTER TABLE "model_jobs" ADD COLUMN "demo" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "master_mode_settings" ADD CONSTRAINT "master_mode_settings_source_file_id_uploaded_files_id_fk" FOREIGN KEY ("source_file_id") REFERENCES "public"."uploaded_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "master_mode_settings" ADD CONSTRAINT "master_mode_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;