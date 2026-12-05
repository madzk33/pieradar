CREATE TABLE "research_backtests" (
	"id" serial PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"config_version" text NOT NULL,
	"universe_version" text NOT NULL,
	"params" jsonb NOT NULL,
	"result" jsonb NOT NULL
);
--> statement-breakpoint
CREATE INDEX "research_backtests_created_idx" ON "research_backtests" USING btree ("created_at");