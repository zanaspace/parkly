ALTER TABLE "corporate_bookings" ALTER COLUMN "billing_period" SET DATA TYPE varchar(10);--> statement-breakpoint
ALTER TABLE "corporate_accounts" ADD COLUMN "billing_cycle_days" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "corporate_accounts" ADD COLUMN "billing_anchor_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "corporate_accounts" ADD COLUMN "payment_terms_days" integer DEFAULT 7 NOT NULL;--> statement-breakpoint
ALTER TABLE "corporate_accounts" ADD COLUMN "credit_limit_kobo" bigint;--> statement-breakpoint
ALTER TABLE "corporate_accounts" ADD COLUMN "billing_suspended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "corporate_accounts" ADD COLUMN "billing_suspended_reason" varchar(50);--> statement-breakpoint
ALTER TABLE "corporate_bookings" ADD COLUMN "invoiced_at" timestamp with time zone;--> statement-breakpoint
-- billing_cycle_days defaults to 0 (legacy calendar-month billing), so every existing tenant's
-- cadence is unchanged by this migration; billing_anchor_at only matters once an admin opts a
-- tenant into a positive custom cycle length.