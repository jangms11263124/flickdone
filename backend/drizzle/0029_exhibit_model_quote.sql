ALTER TABLE "exhibits" ADD COLUMN "image_key" varchar(64);--> statement-breakpoint
ALTER TABLE "exhibits" ADD COLUMN "model_key" varchar(64);--> statement-breakpoint
ALTER TABLE "exhibits" ADD COLUMN "default_material_code" varchar(32);--> statement-breakpoint
ALTER TABLE "exhibits" ADD COLUMN "default_finish_codes" varchar(32)[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "exhibits" ADD COLUMN "default_layer_height_mm" numeric(4, 2);--> statement-breakpoint
ALTER TABLE "exhibits" ADD COLUMN "rights_note" text;--> statement-breakpoint
ALTER TABLE "exhibits" ADD COLUMN "rights_confirmed_at" timestamp with time zone;