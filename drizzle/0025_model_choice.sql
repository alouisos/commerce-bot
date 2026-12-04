ALTER TABLE "sites" ADD COLUMN "chat_model" text;--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "suggestion_model" text;--> statement-breakpoint
ALTER TABLE "sites" ADD CONSTRAINT "sites_chat_model_check" CHECK ("sites"."chat_model" in ('claude-sonnet-5-5', 'claude-haiku-5-5'));--> statement-breakpoint
ALTER TABLE "sites" ADD CONSTRAINT "sites_suggestion_model_check" CHECK ("sites"."suggestion_model" in ('claude-sonnet-5-5', 'claude-haiku-5-5'));