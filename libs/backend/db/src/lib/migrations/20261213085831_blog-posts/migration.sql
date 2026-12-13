CREATE TABLE "blog_posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"translation_key" text NOT NULL,
	"locale" text NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"body_html" text NOT NULL,
	"status" text NOT NULL,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "blog_posts_locale_slug_key" UNIQUE("locale","slug"),
	CONSTRAINT "blog_posts_locale_translation_key" UNIQUE("locale","translation_key"),
	CONSTRAINT "blog_posts_locale_check" CHECK ("locale" IN ('en', 'es')),
	CONSTRAINT "blog_posts_slug_check" CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "blog_posts_status_check" CHECK ("status" IN ('draft', 'published')),
	CONSTRAINT "blog_posts_published_at_check" CHECK ("status" <> 'published' OR "published_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX "blog_posts_published_idx" ON "blog_posts" ("locale","published_at" DESC NULLS LAST,"slug") WHERE "status" = 'published';