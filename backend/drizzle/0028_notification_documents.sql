CREATE TABLE "notification_documents" (
	"notification_id" uuid PRIMARY KEY NOT NULL,
	"file_name" varchar(80) NOT NULL,
	"content" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "notification_documents" ADD CONSTRAINT "notification_documents_notification_id_notifications_id_fk" FOREIGN KEY ("notification_id") REFERENCES "public"."notifications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notification_documents_created_at_idx" ON "notification_documents" USING btree ("created_at");