ALTER TABLE "sites" ADD COLUMN "email_logo_key" text;--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "postal_address" text DEFAULT '' NOT NULL;