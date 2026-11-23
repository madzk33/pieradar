CREATE TABLE "research_fetches" (
	"symbol" text NOT NULL,
	"kind" text NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"meta" jsonb,
	CONSTRAINT "research_fetches_symbol_kind_pk" PRIMARY KEY("symbol","kind")
);
--> statement-breakpoint
CREATE TABLE "research_fundamentals" (
	"symbol" text NOT NULL,
	"metric" text NOT NULL,
	"as_of" date NOT NULL,
	"value" double precision NOT NULL,
	"currency" text,
	CONSTRAINT "research_fundamentals_symbol_metric_as_of_pk" PRIMARY KEY("symbol","metric","as_of")
);
--> statement-breakpoint
CREATE TABLE "research_prices" (
	"symbol" text NOT NULL,
	"day" date NOT NULL,
	"close" double precision NOT NULL,
	"volume" double precision,
	CONSTRAINT "research_prices_symbol_day_pk" PRIMARY KEY("symbol","day")
);
--> statement-breakpoint
CREATE TABLE "research_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"params" jsonb NOT NULL,
	"stages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"result" jsonb,
	"error" text,
	"config_version" text NOT NULL,
	"saved_name" text,
	"saved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "research_runs_saved_idx" ON "research_runs" USING btree ("saved_at");