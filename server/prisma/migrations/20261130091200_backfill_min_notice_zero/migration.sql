-- The column was first added with DEFAULT 24, so rows that predate the opt-in default
-- kept 24. Lead time starts disabled, so reset every existing row to 0.
UPDATE "SiteSetting" SET "minNoticeHours" = 0;
