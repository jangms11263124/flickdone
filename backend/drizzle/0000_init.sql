CREATE TYPE "public"."actor_type" AS ENUM('CUSTOMER', 'OPERATOR', 'SYSTEM', 'EXTERNAL');--> statement-breakpoint
CREATE TYPE "public"."ai_call_kind" AS ENUM('INTERPRET', 'DFM_EXPLAIN', 'EMBED');--> statement-breakpoint
CREATE TYPE "public"."analysis_failure_reason" AS ENUM('PARSE_ERROR', 'WORKER_ERROR', 'QUEUE_TIMEOUT');--> statement-breakpoint
CREATE TYPE "public"."analysis_job_status" AS ENUM('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."analysis_trigger" AS ENUM('UPLOAD', 'CUSTOMER_RETRY', 'OPERATOR_REANALYZE');--> statement-breakpoint
CREATE TYPE "public"."calc_status" AS ENUM('COMPUTED', 'NOT_COMPUTED');--> statement-breakpoint
CREATE TYPE "public"."dfm_rule_code" AS ENUM('BUILD_VOLUME', 'MESH_ERROR', 'MIN_WALL', 'MIN_FEATURE', 'OVERHANG', 'ENCLOSED_CAVITY');--> statement-breakpoint
CREATE TYPE "public"."dfm_verdict" AS ENUM('PASS', 'WARN', 'FAIL');--> statement-breakpoint
CREATE TYPE "public"."event_source" AS ENUM('WEB', 'MES');--> statement-breakpoint
CREATE TYPE "public"."explanation_source" AS ENUM('DEFAULT', 'AI');--> statement-breakpoint
CREATE TYPE "public"."file_format" AS ENUM('STL', 'OBJ', 'PDF', 'PNG', 'JPG');--> statement-breakpoint
CREATE TYPE "public"."file_kind" AS ENUM('MODEL', 'SPEC_DOC');--> statement-breakpoint
CREATE TYPE "public"."file_reject_reason" AS ENUM('FILE_TOO_LARGE', 'UNSUPPORTED_FILE_FORMAT');--> statement-breakpoint
CREATE TYPE "public"."file_status" AS ENUM('UPLOADING', 'UPLOADED', 'INVALID');--> statement-breakpoint
CREATE TYPE "public"."finish_pricing_type" AS ENUM('PER_ITEM', 'PER_SURFACE');--> statement-breakpoint
CREATE TYPE "public"."idempotency_scope" AS ENUM('USER', 'GUEST', 'SERVICE');--> statement-breakpoint
CREATE TYPE "public"."idempotency_status" AS ENUM('IN_PROGRESS', 'COMPLETED');--> statement-breakpoint
CREATE TYPE "public"."length_unit" AS ENUM('MM', 'INCH');--> statement-breakpoint
CREATE TYPE "public"."measured_target" AS ENUM('ORIGINAL', 'REPAIRED');--> statement-breakpoint
CREATE TYPE "public"."not_applied_reason" AS ENUM('LATE', 'DUPLICATE');--> statement-breakpoint
CREATE TYPE "public"."notification_channel" AS ENUM('EMAIL');--> statement-breakpoint
CREATE TYPE "public"."notification_status" AS ENUM('PENDING', 'SENDING', 'SENT', 'FAILED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."order_status" AS ENUM('RECEIVED', 'REVIEWING', 'QUEUED', 'PRINTING', 'COMPLETED', 'SHIPPED', 'CANCELLED', 'REJECTED');--> statement-breakpoint
CREATE TYPE "public"."orientation" AS ENUM('ORIGINAL', 'X_UP', 'Y_UP');--> statement-breakpoint
CREATE TYPE "public"."outbox_status" AS ENUM('PENDING', 'PUBLISHED');--> statement-breakpoint
CREATE TYPE "public"."payment_kind" AS ENUM('PAYMENT', 'REFUND');--> statement-breakpoint
CREATE TYPE "public"."payment_provider" AS ENUM('MANUAL', 'PG');--> statement-breakpoint
CREATE TYPE "public"."payment_purpose" AS ENUM('ORDER', 'REMAKE');--> statement-breakpoint
CREATE TYPE "public"."payment_result" AS ENUM('SUCCEEDED', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."payment_status" AS ENUM('UNPAID', 'PAID', 'REFUND_REQUESTED', 'REFUNDED');--> statement-breakpoint
CREATE TYPE "public"."policy_setting_key" AS ENUM('PRICING', 'RAG', 'DFM', 'REVIEW', 'CALENDAR', 'ORDER');--> statement-breakpoint
CREATE TYPE "public"."policy_status" AS ENUM('ACTIVE', 'RETIRED');--> statement-breakpoint
CREATE TYPE "public"."pricing_source" AS ENUM('ENGINE', 'MANUAL');--> statement-breakpoint
CREATE TYPE "public"."quote_status" AS ENUM('DRAFT', 'IN_REVIEW', 'QUOTED', 'ACCEPTED', 'REJECTED', 'EXPIRED');--> statement-breakpoint
CREATE TYPE "public"."remake_fault" AS ENUM('COMPANY', 'CUSTOMER');--> statement-breakpoint
CREATE TYPE "public"."repair_status" AS ENUM('NOT_NEEDED', 'SUCCEEDED', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."review_task_status" AS ENUM('OPEN', 'APPROVED', 'ADJUSTED', 'REJECTED');--> statement-breakpoint
CREATE TYPE "public"."revision_created_by_type" AS ENUM('CUSTOMER', 'OPERATOR');--> statement-breakpoint
CREATE TYPE "public"."service_scope" AS ENUM('PRODUCTION_READ', 'PRODUCTION_EVENT_WRITE', 'SHIPMENT_WRITE');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('CUSTOMER', 'OPERATOR', 'ADMIN');--> statement-breakpoint
CREATE TYPE "public"."user_status" AS ENUM('INVITED', 'ACTIVE', 'DISABLED');--> statement-breakpoint
CREATE TYPE "public"."user_token_purpose" AS ENUM('INVITE', 'PASSWORD_RESET');--> statement-breakpoint
CREATE TABLE "guest_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"token_hash" char(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"claimed_by" uuid,
	"closed_at" timestamp with time zone,
	CONSTRAINT "guest_sessions_tokenHash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "login_attempts" (
	"subject_key" varchar(160) PRIMARY KEY NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	"window_started_at" timestamp with time zone NOT NULL,
	"delay_until" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "rate_limit_counters" (
	"counter_key" varchar(160) PRIMARY KEY NOT NULL,
	"window_started_at" timestamp with time zone NOT NULL,
	"count" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "refresh_families" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "refresh_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"family_id" uuid NOT NULL,
	"token_version" integer NOT NULL,
	"token_hash" char(64) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"grace_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "refresh_tokens_tokenHash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "service_clients" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_id" varchar(24) NOT NULL,
	"name" varchar(100) NOT NULL,
	"token_hash" char(64) NOT NULL,
	"scopes" "service_scope"[] NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "service_clients_publicId_unique" UNIQUE("public_id"),
	CONSTRAINT "service_clients_tokenHash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "user_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"purpose" "user_token_purpose" NOT NULL,
	"token_hash" char(64) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "user_tokens_tokenHash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_id" varchar(24) NOT NULL,
	"email" varchar(255) NOT NULL,
	"password_hash" varchar(255),
	"name" varchar(100),
	"company_name" varchar(100),
	"phone" varchar(30),
	"role" "user_role" NOT NULL,
	"status" "user_status" NOT NULL,
	"token_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "users_publicId_unique" UNIQUE("public_id"),
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "analysis_jobs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"file_id" uuid NOT NULL,
	"trigger" "analysis_trigger" NOT NULL,
	"analysis_key" varchar(128),
	"analyzer_version" varchar(32) NOT NULL,
	"status" "analysis_job_status" DEFAULT 'QUEUED' NOT NULL,
	"failure_reason" "analysis_failure_reason",
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"attempt_id" uuid,
	"lease_until" timestamp with time zone,
	"attempt_started_at" timestamp with time zone,
	"attempt_deadline_at" timestamp with time zone,
	"next_attempt_at" timestamp with time zone,
	"queue_deadline_at" timestamp with time zone NOT NULL,
	"job_deadline_at" timestamp with time zone NOT NULL,
	"last_published_at" timestamp with time zone,
	"post_process_started_at" timestamp with time zone,
	"post_process_completed_at" timestamp with time zone,
	"post_process_attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"mesh_analysis_id" uuid,
	"reused" boolean DEFAULT false NOT NULL,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "mesh_analyses" (
	"id" uuid PRIMARY KEY NOT NULL,
	"analysis_key" varchar(128) NOT NULL,
	"analyzer_version" varchar(32) NOT NULL,
	"settings_hash" varchar(64) NOT NULL,
	"unit" "length_unit" NOT NULL,
	"measured_target" "measured_target" NOT NULL,
	"repair_status" "repair_status" NOT NULL,
	"output_storage_key" varchar(255),
	"preview_storage_key" varchar(255),
	"bbox_x_mm" numeric(10, 3),
	"bbox_y_mm" numeric(10, 3),
	"bbox_z_mm" numeric(10, 3),
	"orientations" jsonb,
	"volume_mm3" numeric(14, 3),
	"surface_area_mm2" numeric(14, 3),
	"overhang_ratio" numeric(6, 4),
	"is_watertight" boolean,
	"is_manifold" boolean,
	"has_self_intersection" boolean,
	"triangle_count" integer,
	"wall_thickness_p_01_mm" numeric(8, 3),
	"min_feature_mm" numeric(8, 3),
	"has_enclosed_cavity" boolean,
	"features" jsonb,
	"embedding" vector,
	"embedding_version" varchar(32),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mesh_analyses_analysisKey_unique" UNIQUE("analysis_key")
);
--> statement-breakpoint
CREATE TABLE "outbox_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"event_type" varchar(40) NOT NULL,
	"aggregate_id" uuid NOT NULL,
	"payload" jsonb NOT NULL,
	"status" "outbox_status" DEFAULT 'PENDING' NOT NULL,
	"publish_attempts" integer DEFAULT 0 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "print_history" (
	"id" uuid PRIMARY KEY NOT NULL,
	"history_no" varchar(20) NOT NULL,
	"printed_date" date NOT NULL,
	"shape_ref" varchar(20),
	"material_code" varchar(32) NOT NULL,
	"layer_height_mm" numeric(4, 2) NOT NULL,
	"quantity" integer NOT NULL,
	"predicted_print_seconds" integer NOT NULL,
	"actual_print_seconds" integer NOT NULL,
	"predicted_material_mm3" numeric(14, 3) NOT NULL,
	"actual_material_mm3" numeric(14, 3) NOT NULL,
	"defect" boolean DEFAULT false NOT NULL,
	"defect_type" varchar(40),
	"reprinted" boolean DEFAULT false NOT NULL,
	"features" jsonb,
	"embedding" vector,
	"embedding_version" varchar(32),
	CONSTRAINT "print_history_historyNo_unique" UNIQUE("history_no")
);
--> statement-breakpoint
CREATE TABLE "uploaded_files" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_id" varchar(24) NOT NULL,
	"owner_id" uuid,
	"guest_session_id" uuid,
	"kind" "file_kind" NOT NULL,
	"format" "file_format" NOT NULL,
	"original_name" varchar(255),
	"upload_key" varchar(255) NOT NULL,
	"storage_key" varchar(255),
	"size_bytes" bigint,
	"sha256" char(64),
	"unit" "length_unit" NOT NULL,
	"status" "file_status" DEFAULT 'UPLOADING' NOT NULL,
	"reject_reason" "file_reject_reason",
	"current_analysis_job_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"purged_at" timestamp with time zone,
	CONSTRAINT "uploaded_files_publicId_unique" UNIQUE("public_id"),
	CONSTRAINT "uploaded_files_owner_xor" CHECK (("uploaded_files"."owner_id" IS NOT NULL) <> ("uploaded_files"."guest_session_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "ai_call_logs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" "ai_call_kind" NOT NULL,
	"quote_id" uuid,
	"mesh_analysis_id" uuid,
	"print_history_id" uuid,
	"embedding_version" varchar(32),
	"round" integer,
	"attempt_no" integer,
	"input_file_id" uuid,
	"input_text" text,
	"raw_output" text,
	"result" jsonb,
	"schema_valid" boolean,
	"model" varchar(100),
	"prompt_version" varchar(32),
	"latency_ms" integer,
	"error" varchar(255),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dfm_results" (
	"id" uuid PRIMARY KEY NOT NULL,
	"quote_revision_item_id" uuid NOT NULL,
	"rule_code" "dfm_rule_code" NOT NULL,
	"verdict" "dfm_verdict" NOT NULL,
	"measured_value" numeric(12, 4),
	"threshold" numeric(12, 4),
	"explanation" text,
	"explanation_source" "explanation_source" DEFAULT 'DEFAULT' NOT NULL,
	"explanation_model" varchar(100),
	"explanation_prompt_version" varchar(32)
);
--> statement-breakpoint
CREATE TABLE "quote_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"quote_id" uuid NOT NULL,
	"item_no" integer NOT NULL,
	"file_id" uuid NOT NULL,
	"material_code" varchar(32),
	"quantity" integer,
	"finish_codes" varchar(32)[] DEFAULT '{}' NOT NULL,
	"layer_height_mm" numeric(4, 2),
	"requested_material_text" text,
	"requested_finish_text" text,
	"draft_options" jsonb,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "quote_items_quote_item_no_uq" UNIQUE("quote_id","item_no"),
	CONSTRAINT "quote_items_quote_id_id_uq" UNIQUE("quote_id","id"),
	CONSTRAINT "quote_items_item_no_range" CHECK ("quote_items"."item_no" BETWEEN 1 AND 99),
	CONSTRAINT "quote_items_quantity_range" CHECK ("quote_items"."quantity" IS NULL OR "quote_items"."quantity" BETWEEN 1 AND 10000)
);
--> statement-breakpoint
CREATE TABLE "quote_revision_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"quote_revision_id" uuid NOT NULL,
	"quote_id" uuid NOT NULL,
	"quote_item_id" uuid NOT NULL,
	"item_no" integer NOT NULL,
	"file_id" uuid NOT NULL,
	"calc_status" "calc_status" NOT NULL,
	"pricing_source" "pricing_source",
	"mesh_analysis_id" uuid,
	"output_mesh_analysis_id" uuid,
	"material_code" varchar(32),
	"requested_material_text" text,
	"requested_finish_text" text,
	"quantity" integer,
	"finish_codes" varchar(32)[] DEFAULT '{}' NOT NULL,
	"layer_height_mm" numeric(4, 2),
	"orientation" "orientation",
	"material_cost_krw" integer,
	"machine_cost_krw" integer,
	"finish_cost_krw" integer,
	"line_fixed_cost_krw" integer,
	"rag_time_factor" numeric(6, 4),
	"rag_material_factor" numeric(6, 4),
	"cost_krw" integer,
	"margin_rate" numeric(5, 4),
	"margin_krw" integer,
	"unit_price_krw" integer,
	"quantity_discount_rate" numeric(5, 4),
	"line_total_krw" bigint,
	"lead_time_business_days" integer,
	"dfm_verdict" "dfm_verdict",
	"breakdown" jsonb,
	CONSTRAINT "quote_revision_items_rev_item_no_uq" UNIQUE("quote_revision_id","item_no"),
	CONSTRAINT "quote_revision_items_quantity_range" CHECK ("quote_revision_items"."quantity" IS NULL OR "quote_revision_items"."quantity" BETWEEN 1 AND 10000)
);
--> statement-breakpoint
CREATE TABLE "quote_revisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"quote_id" uuid NOT NULL,
	"revision_no" integer NOT NULL,
	"pricing_policy_id" uuid NOT NULL,
	"machine_profile_code" varchar(32) NOT NULL,
	"embedding_version" varchar(32),
	"created_by_type" "revision_created_by_type" NOT NULL,
	"created_by" uuid,
	"change_reason" text,
	"requested_due_date" date,
	"items_total_krw" bigint,
	"total_krw" bigint,
	"vat_rate" numeric(5, 4) NOT NULL,
	"vat_krw" bigint,
	"currency" varchar(3) DEFAULT 'KRW' NOT NULL,
	"lead_time_business_days" integer,
	"dfm_verdict" "dfm_verdict",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quote_revisions_quote_rev_no_uq" UNIQUE("quote_id","revision_no"),
	CONSTRAINT "quote_revisions_quote_id_id_uq" UNIQUE("quote_id","id")
);
--> statement-breakpoint
CREATE TABLE "quotes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"quote_no" varchar(20) NOT NULL,
	"customer_id" uuid,
	"guest_session_id" uuid,
	"status" "quote_status" DEFAULT 'DRAFT' NOT NULL,
	"request_text" text,
	"spec_file_id" uuid,
	"customer_note" text,
	"requested_due_date" date,
	"needs_review" boolean DEFAULT false NOT NULL,
	"source_order_id" uuid,
	"current_revision_no" integer,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "quotes_quoteNo_unique" UNIQUE("quote_no"),
	CONSTRAINT "quotes_owner_xor" CHECK (("quotes"."customer_id" IS NOT NULL) <> ("quotes"."guest_session_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "rag_matches" (
	"id" uuid PRIMARY KEY NOT NULL,
	"quote_revision_item_id" uuid NOT NULL,
	"print_history_id" uuid NOT NULL,
	"rank" integer NOT NULL,
	"similarity" numeric(6, 4) NOT NULL,
	"time_ratio" numeric(8, 4) NOT NULL,
	"material_ratio" numeric(8, 4) NOT NULL,
	"excluded" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "review_tasks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_id" varchar(24) NOT NULL,
	"quote_id" uuid NOT NULL,
	"quote_revision_id" uuid NOT NULL,
	"status" "review_task_status" DEFAULT 'OPEN' NOT NULL,
	"reasons" jsonb NOT NULL,
	"assignee_id" uuid,
	"resolution_note" text,
	"rejection_reason" text,
	"expected_reply_at" timestamp with time zone,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_tasks_publicId_unique" UNIQUE("public_id")
);
--> statement-breakpoint
CREATE TABLE "daily_sequences" (
	"prefix" varchar(8) NOT NULL,
	"biz_date" date NOT NULL,
	"last_value" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "daily_sequences_prefix_biz_date_pk" PRIMARY KEY("prefix","biz_date")
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"scope_type" "idempotency_scope" NOT NULL,
	"scope_id" uuid NOT NULL,
	"key" varchar(128) NOT NULL,
	"request_hash" char(64) NOT NULL,
	"status" "idempotency_status" DEFAULT 'IN_PROGRESS' NOT NULL,
	"owner_token" uuid NOT NULL,
	"locked_until" timestamp with time zone NOT NULL,
	"response_status" integer,
	"response_body" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "idempotency_keys_scope_type_scope_id_key_pk" PRIMARY KEY("scope_type","scope_id","key")
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"order_id" uuid,
	"quote_id" uuid,
	"channel" "notification_channel" DEFAULT 'EMAIL' NOT NULL,
	"template" varchar(40) NOT NULL,
	"recipient_email" varchar(255) NOT NULL,
	"dedupe_key" varchar(160) NOT NULL,
	"status" "notification_status" DEFAULT 'PENDING' NOT NULL,
	"lease_until" timestamp with time zone,
	"send_token" uuid,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"next_attempt_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "notifications_dedupeKey_unique" UNIQUE("dedupe_key")
);
--> statement-breakpoint
CREATE TABLE "order_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"item_no" varchar(28) NOT NULL,
	"order_id" uuid NOT NULL,
	"quote_revision_item_id" uuid NOT NULL,
	"file_id" uuid NOT NULL,
	"output_mesh_analysis_id" uuid,
	"material_code" varchar(32) NOT NULL,
	"quantity" integer NOT NULL,
	"layer_height_mm" numeric(4, 2) NOT NULL,
	"finish_codes" varchar(32)[] NOT NULL,
	"orientation" "orientation" NOT NULL,
	"requested_due_date" date,
	"unit_price_krw" integer NOT NULL,
	"quantity_discount_rate" numeric(5, 4) NOT NULL,
	"pricing_source" "pricing_source" NOT NULL,
	"line_fixed_cost_krw" integer NOT NULL,
	"line_total_krw" bigint NOT NULL,
	"currency" varchar(3) DEFAULT 'KRW' NOT NULL,
	"remake_count" integer DEFAULT 0 NOT NULL,
	"external_ref" varchar(64),
	CONSTRAINT "order_items_itemNo_unique" UNIQUE("item_no")
);
--> statement-breakpoint
CREATE TABLE "order_status_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"from_status" "order_status",
	"to_status" "order_status" NOT NULL,
	"applied" boolean NOT NULL,
	"not_applied_reason" "not_applied_reason",
	"is_rollback" boolean DEFAULT false NOT NULL,
	"rollback_item_nos" jsonb,
	"fault" "remake_fault",
	"remake_charge_krw" bigint,
	"reason" text,
	"actor_type" "actor_type" NOT NULL,
	"actor_user_id" uuid,
	"service_client_id" uuid,
	"source" "event_source" NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_status_events_order_seq_uq" UNIQUE("order_id","seq"),
	CONSTRAINT "order_status_events_rollback_fault" CHECK (NOT "order_status_events"."is_rollback" OR "order_status_events"."fault" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_no" varchar(24) NOT NULL,
	"customer_id" uuid NOT NULL,
	"quote_id" uuid NOT NULL,
	"quote_revision_id" uuid NOT NULL,
	"status" "order_status" DEFAULT 'RECEIVED' NOT NULL,
	"status_occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"production_started_at" timestamp with time zone,
	"printing_started_at" timestamp with time zone,
	"remake_count" integer DEFAULT 0 NOT NULL,
	"remake_charge_krw" bigint DEFAULT 0 NOT NULL,
	"remake_charge_vat_krw" bigint DEFAULT 0 NOT NULL,
	"payment_status" "payment_status" DEFAULT 'UNPAID' NOT NULL,
	"items_total_krw" bigint NOT NULL,
	"total_krw" bigint NOT NULL,
	"vat_krw" bigint NOT NULL,
	"vat_rate" numeric(5, 4) NOT NULL,
	"currency" varchar(3) DEFAULT 'KRW' NOT NULL,
	"review_flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"lead_time_business_days" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_orderNo_unique" UNIQUE("order_no"),
	CONSTRAINT "orders_quoteId_unique" UNIQUE("quote_id")
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"kind" "payment_kind" NOT NULL,
	"purpose" "payment_purpose" DEFAULT 'ORDER' NOT NULL,
	"provider" "payment_provider" DEFAULT 'MANUAL' NOT NULL,
	"method" varchar(40),
	"status" "payment_result" NOT NULL,
	"amount_krw" bigint NOT NULL,
	"currency" varchar(3) DEFAULT 'KRW' NOT NULL,
	"provider_ref" varchar(128),
	"memo" text,
	"confirmed_by" uuid,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finishes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"code" varchar(32) NOT NULL,
	"name" varchar(100) NOT NULL,
	"required" boolean DEFAULT false NOT NULL,
	"pricing_type" "finish_pricing_type" NOT NULL,
	"base_krw" integer DEFAULT 0 NOT NULL,
	"krw_per_cm2" integer DEFAULT 0 NOT NULL,
	"overhang_multiplier" numeric(4, 2) DEFAULT '1' NOT NULL,
	"lead_time_add_days" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "finishes_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "machine_profiles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"code" varchar(32) NOT NULL,
	"name" varchar(100) NOT NULL,
	"build_x_mm" integer NOT NULL,
	"build_y_mm" integer NOT NULL,
	"build_z_mm" integer NOT NULL,
	"setup_seconds" integer NOT NULL,
	"hourly_rate_krw" integer NOT NULL,
	"layer_heights_mm" numeric(4, 2)[] NOT NULL,
	"default_layer_height_mm" numeric(4, 2) NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "machine_profiles_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "material_finishes" (
	"material_id" uuid NOT NULL,
	"finish_id" uuid NOT NULL,
	CONSTRAINT "material_finishes_material_id_finish_id_pk" PRIMARY KEY("material_id","finish_id")
);
--> statement-breakpoint
CREATE TABLE "materials" (
	"id" uuid PRIMARY KEY NOT NULL,
	"code" varchar(32) NOT NULL,
	"name" varchar(100) NOT NULL,
	"price_per_cm3_krw" integer NOT NULL,
	"density_g_cm3" numeric(6, 3) NOT NULL,
	"support_factor" numeric(5, 3) NOT NULL,
	"min_wall_mm" numeric(4, 2) NOT NULL,
	"sec_per_layer" jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "materials_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "policy_settings" (
	"key" "policy_setting_key" PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pricing_policies" (
	"id" uuid PRIMARY KEY NOT NULL,
	"version" varchar(40) NOT NULL,
	"status" "policy_status" NOT NULL,
	"snapshot" jsonb NOT NULL,
	"change_note" text,
	"published_by" uuid,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pricing_policies_version_unique" UNIQUE("version")
);
--> statement-breakpoint
ALTER TABLE "guest_sessions" ADD CONSTRAINT "guest_sessions_claimed_by_users_id_fk" FOREIGN KEY ("claimed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refresh_families" ADD CONSTRAINT "refresh_families_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_family_id_refresh_families_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."refresh_families"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_tokens" ADD CONSTRAINT "user_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_jobs" ADD CONSTRAINT "analysis_jobs_file_id_uploaded_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."uploaded_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_jobs" ADD CONSTRAINT "analysis_jobs_mesh_analysis_id_mesh_analyses_id_fk" FOREIGN KEY ("mesh_analysis_id") REFERENCES "public"."mesh_analyses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD CONSTRAINT "uploaded_files_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD CONSTRAINT "uploaded_files_guest_session_id_guest_sessions_id_fk" FOREIGN KEY ("guest_session_id") REFERENCES "public"."guest_sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD CONSTRAINT "uploaded_files_current_analysis_job_id_analysis_jobs_id_fk" FOREIGN KEY ("current_analysis_job_id") REFERENCES "public"."analysis_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_call_logs" ADD CONSTRAINT "ai_call_logs_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_call_logs" ADD CONSTRAINT "ai_call_logs_mesh_analysis_id_mesh_analyses_id_fk" FOREIGN KEY ("mesh_analysis_id") REFERENCES "public"."mesh_analyses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_call_logs" ADD CONSTRAINT "ai_call_logs_print_history_id_print_history_id_fk" FOREIGN KEY ("print_history_id") REFERENCES "public"."print_history"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_call_logs" ADD CONSTRAINT "ai_call_logs_input_file_id_uploaded_files_id_fk" FOREIGN KEY ("input_file_id") REFERENCES "public"."uploaded_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dfm_results" ADD CONSTRAINT "dfm_results_quote_revision_item_id_quote_revision_items_id_fk" FOREIGN KEY ("quote_revision_item_id") REFERENCES "public"."quote_revision_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_items" ADD CONSTRAINT "quote_items_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_items" ADD CONSTRAINT "quote_items_file_id_uploaded_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."uploaded_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_revision_items" ADD CONSTRAINT "quote_revision_items_quote_revision_id_quote_revisions_id_fk" FOREIGN KEY ("quote_revision_id") REFERENCES "public"."quote_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_revision_items" ADD CONSTRAINT "quote_revision_items_file_id_uploaded_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."uploaded_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_revision_items" ADD CONSTRAINT "quote_revision_items_mesh_analysis_id_mesh_analyses_id_fk" FOREIGN KEY ("mesh_analysis_id") REFERENCES "public"."mesh_analyses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_revision_items" ADD CONSTRAINT "quote_revision_items_output_mesh_analysis_id_mesh_analyses_id_fk" FOREIGN KEY ("output_mesh_analysis_id") REFERENCES "public"."mesh_analyses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_revision_items" ADD CONSTRAINT "quote_revision_items_quote_item_fk" FOREIGN KEY ("quote_id","quote_item_id") REFERENCES "public"."quote_items"("quote_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_revisions" ADD CONSTRAINT "quote_revisions_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_revisions" ADD CONSTRAINT "quote_revisions_pricing_policy_id_pricing_policies_id_fk" FOREIGN KEY ("pricing_policy_id") REFERENCES "public"."pricing_policies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_revisions" ADD CONSTRAINT "quote_revisions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_customer_id_users_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_guest_session_id_guest_sessions_id_fk" FOREIGN KEY ("guest_session_id") REFERENCES "public"."guest_sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_spec_file_id_uploaded_files_id_fk" FOREIGN KEY ("spec_file_id") REFERENCES "public"."uploaded_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_source_order_id_orders_id_fk" FOREIGN KEY ("source_order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rag_matches" ADD CONSTRAINT "rag_matches_quote_revision_item_id_quote_revision_items_id_fk" FOREIGN KEY ("quote_revision_item_id") REFERENCES "public"."quote_revision_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rag_matches" ADD CONSTRAINT "rag_matches_print_history_id_print_history_id_fk" FOREIGN KEY ("print_history_id") REFERENCES "public"."print_history"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_tasks" ADD CONSTRAINT "review_tasks_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_tasks" ADD CONSTRAINT "review_tasks_assignee_id_users_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_tasks" ADD CONSTRAINT "review_tasks_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_tasks" ADD CONSTRAINT "review_tasks_quote_revision_fk" FOREIGN KEY ("quote_id","quote_revision_id") REFERENCES "public"."quote_revisions"("quote_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_quote_revision_item_id_quote_revision_items_id_fk" FOREIGN KEY ("quote_revision_item_id") REFERENCES "public"."quote_revision_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_file_id_uploaded_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."uploaded_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_output_mesh_analysis_id_mesh_analyses_id_fk" FOREIGN KEY ("output_mesh_analysis_id") REFERENCES "public"."mesh_analyses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_status_events" ADD CONSTRAINT "order_status_events_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_status_events" ADD CONSTRAINT "order_status_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_status_events" ADD CONSTRAINT "order_status_events_service_client_id_service_clients_id_fk" FOREIGN KEY ("service_client_id") REFERENCES "public"."service_clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_id_users_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_quote_revision_fk" FOREIGN KEY ("quote_id","quote_revision_id") REFERENCES "public"."quote_revisions"("quote_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_finishes" ADD CONSTRAINT "material_finishes_material_id_materials_id_fk" FOREIGN KEY ("material_id") REFERENCES "public"."materials"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_finishes" ADD CONSTRAINT "material_finishes_finish_id_finishes_id_fk" FOREIGN KEY ("finish_id") REFERENCES "public"."finishes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policy_settings" ADD CONSTRAINT "policy_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pricing_policies" ADD CONSTRAINT "pricing_policies_published_by_users_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_jobs_active_file_uq" ON "analysis_jobs" USING btree ("file_id") WHERE "analysis_jobs"."status" IN ('QUEUED', 'RUNNING');--> statement-breakpoint
CREATE UNIQUE INDEX "quotes_spec_file_uq" ON "quotes" USING btree ("spec_file_id") WHERE "quotes"."spec_file_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "review_tasks_open_quote_uq" ON "review_tasks" USING btree ("quote_id") WHERE "review_tasks"."status" = 'OPEN';--> statement-breakpoint
CREATE UNIQUE INDEX "pricing_policies_active_uq" ON "pricing_policies" USING btree ("status") WHERE "pricing_policies"."status" = 'ACTIVE';