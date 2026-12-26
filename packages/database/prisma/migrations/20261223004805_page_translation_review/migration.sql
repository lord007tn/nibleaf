-- Expand-only: which source text each translated page was last checked
-- against. No existing rows or columns change, and nothing is backfilled:
-- translations that already exist start as "not reviewed".
CREATE TABLE "page_translation_review" (
  "pageId" TEXT NOT NULL PRIMARY KEY REFERENCES "page"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "projectId" TEXT NOT NULL REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "sourcePageId" TEXT NOT NULL,
  "sourceHash" TEXT NOT NULL,
  "sourceTitle" TEXT NOT NULL,
  "sourceDescription" TEXT,
  "sourceContent" TEXT,
  "decision" TEXT NOT NULL CHECK ("decision" IN ('reviewed', 'intentional', 'baseline')),
  "reviewedById" TEXT REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "reviewedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "page_translation_review_projectId_idx" ON "page_translation_review"("projectId");
CREATE INDEX "page_translation_review_sourcePageId_idx" ON "page_translation_review"("sourcePageId");
CREATE INDEX "page_translation_review_reviewedById_idx" ON "page_translation_review"("reviewedById");
