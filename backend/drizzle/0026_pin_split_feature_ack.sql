ALTER TABLE "mesh_analyses" ADD COLUMN "pin_split" jsonb;--> statement-breakpoint
ALTER TABLE "dfm_results" ADD COLUMN "ack_required" boolean DEFAULT true NOT NULL;