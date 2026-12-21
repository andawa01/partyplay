-- AlterTable
ALTER TABLE "SiteSetting" ADD COLUMN     "minNoticeHours" INTEGER NOT NULL DEFAULT 24,
ADD COLUMN     "sameDayCutoffHour" INTEGER;
