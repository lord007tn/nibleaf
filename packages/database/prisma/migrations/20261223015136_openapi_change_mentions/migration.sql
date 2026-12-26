-- Remember what an API spec change removed, and the page mentions a team keeps
-- on purpose. Adds one nullable column and one table; the previous release
-- ignores both.

-- AlterTable
ALTER TABLE "openapi_document" ADD COLUMN "changes" JSONB;

-- CreateTable
CREATE TABLE "openapi_mention_dismissal" (
    "projectId" TEXT NOT NULL,
    "pageId" TEXT NOT NULL,
    "changeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "openapi_mention_dismissal_pkey" PRIMARY KEY ("projectId", "pageId", "changeKey")
);

-- AddForeignKey
ALTER TABLE "openapi_mention_dismissal" ADD CONSTRAINT "openapi_mention_dismissal_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
