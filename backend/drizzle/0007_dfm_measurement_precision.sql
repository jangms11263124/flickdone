ALTER TABLE "mesh_analyses" ALTER COLUMN "bbox_x_mm" SET DATA TYPE numeric(30, 18);--> statement-breakpoint
ALTER TABLE "mesh_analyses" ALTER COLUMN "bbox_y_mm" SET DATA TYPE numeric(30, 18);--> statement-breakpoint
ALTER TABLE "mesh_analyses" ALTER COLUMN "bbox_z_mm" SET DATA TYPE numeric(30, 18);--> statement-breakpoint
ALTER TABLE "mesh_analyses" ALTER COLUMN "overhang_ratio" SET DATA TYPE numeric(30, 18);--> statement-breakpoint
ALTER TABLE "mesh_analyses" ALTER COLUMN "wall_thickness_p01_mm" SET DATA TYPE numeric(30, 18);--> statement-breakpoint
ALTER TABLE "mesh_analyses" ALTER COLUMN "min_feature_mm" SET DATA TYPE numeric(30, 18);--> statement-breakpoint
ALTER TABLE "dfm_results" ALTER COLUMN "measured_value" SET DATA TYPE numeric(30, 18);--> statement-breakpoint
ALTER TABLE "dfm_results" ALTER COLUMN "threshold" SET DATA TYPE numeric(30, 18);