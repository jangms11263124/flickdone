ALTER TABLE "orders" ADD COLUMN "recipient_name" varchar(50);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "recipient_phone" varchar(20);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "shipping_postal_code" varchar(5);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "shipping_address1" varchar(200);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "shipping_address2" varchar(200);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "shipping_note" varchar(200);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "shipping_privacy_agreed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "status_notifications" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_shipping_complete" CHECK (("orders"."recipient_name" IS NULL) = ("orders"."recipient_phone" IS NULL)
        AND ("orders"."recipient_name" IS NULL) = ("orders"."shipping_postal_code" IS NULL)
        AND ("orders"."recipient_name" IS NULL) = ("orders"."shipping_address1" IS NULL)
        AND ("orders"."recipient_name" IS NOT NULL OR ("orders"."shipping_address2" IS NULL AND "orders"."shipping_note" IS NULL))
        AND ("orders"."recipient_name" IS NULL OR "orders"."shipping_privacy_agreed_at" IS NOT NULL));