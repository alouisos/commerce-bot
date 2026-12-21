ALTER TABLE "kb_sources" ADD COLUMN "language" text;--> statement-breakpoint
ALTER TABLE "kb_sources" ADD COLUMN "product_name" text;--> statement-breakpoint
ALTER TABLE "kb_sources" ADD COLUMN "product_price" text;--> statement-breakpoint
ALTER TABLE "kb_sources" ADD COLUMN "product_summary" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "sources" jsonb;