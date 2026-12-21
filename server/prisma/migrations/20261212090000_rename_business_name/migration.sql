-- AlterTable
ALTER TABLE "SiteSetting" ALTER COLUMN "businessName" SET DEFAULT 'Bounciellepartyevents';

-- Data: rename the existing row so the live site shows the new name after deploy.
UPDATE "SiteSetting" SET "businessName" = 'Bounciellepartyevents' WHERE "businessName" = 'PartyPlay';
