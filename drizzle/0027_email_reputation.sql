CREATE TABLE "email_sends" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"site_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"provider_id" text,
	"sent_at" timestamp NOT NULL,
	"outcome" text,
	"outcome_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "dmarc_status" text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "dmarc_checked_at" timestamp;--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "email_paused_at" timestamp;--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "email_pause_reason" text;--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "email_resumed_at" timestamp;--> statement-breakpoint
ALTER TABLE "email_sends" ADD CONSTRAINT "email_sends_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "email_sends_provider_idx" ON "email_sends" USING btree ("provider_id");--> statement-breakpoint
CREATE INDEX "email_sends_site_sent_idx" ON "email_sends" USING btree ("site_id","sent_at");