CREATE TABLE "bookings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"site_id" uuid NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"phone" text NOT NULL,
	"best_time" text DEFAULT '' NOT NULL,
	"language" text NOT NULL,
	"clinic_email_status" text DEFAULT 'pending' NOT NULL,
	"visitor_email_status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "bookings_clinic_email_status_check" CHECK ("bookings"."clinic_email_status" in ('pending', 'sent', 'failed')),
	CONSTRAINT "bookings_visitor_email_status_check" CHECK ("bookings"."visitor_email_status" in ('pending', 'sent', 'skipped', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "purpose" text DEFAULT 'assistant' NOT NULL;--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "bookings_email" text;--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "clinic_phone" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "clinic_address" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "clinic_website" text;--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "privacy_url" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bookings_site_created_idx" ON "bookings" USING btree ("site_id","created_at");--> statement-breakpoint
CREATE INDEX "bookings_site_email_idx" ON "bookings" USING btree ("site_id","email");--> statement-breakpoint
ALTER TABLE "sites" ADD CONSTRAINT "sites_purpose_check" CHECK ("sites"."purpose" in ('assistant', 'booking'));