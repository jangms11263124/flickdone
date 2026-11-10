CREATE TABLE "exhibits" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_id" varchar(24) NOT NULL,
	"number" integer NOT NULL,
	"title" varchar(200) NOT NULL,
	"description" text NOT NULL,
	"audio_key" varchar(64),
	"hidden_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "exhibits_publicId_unique" UNIQUE("public_id"),
	CONSTRAINT "exhibits_number_unique" UNIQUE("number")
);
