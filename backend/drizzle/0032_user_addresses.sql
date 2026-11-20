CREATE TABLE "user_addresses" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_id" varchar(24) NOT NULL,
	"user_id" uuid NOT NULL,
	"label" varchar(30),
	"recipient_name" varchar(50) NOT NULL,
	"recipient_phone" varchar(20) NOT NULL,
	"postal_code" varchar(5) NOT NULL,
	"address1" varchar(200) NOT NULL,
	"address2" varchar(200) NOT NULL,
	"note" varchar(200),
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_addresses_publicId_unique" UNIQUE("public_id")
);
--> statement-breakpoint
ALTER TABLE "user_addresses" ADD CONSTRAINT "user_addresses_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_addresses_user_idx" ON "user_addresses" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "user_addresses_default_uq" ON "user_addresses" USING btree ("user_id") WHERE "user_addresses"."is_default";