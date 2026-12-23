-- Reader problems a team dismissed from the website overview, for 30 days each.
-- "signalKey" is an opaque hash; no search term, question or page path is stored.
-- Expand-only: a new table, which the previous release neither reads nor writes.
-- CreateTable
CREATE TABLE "reader_problem_dismissal" (
    "projectId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "signalKey" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reader_problem_dismissal_pkey" PRIMARY KEY ("projectId","kind","signalKey")
);

-- CreateIndex
CREATE INDEX "reader_problem_dismissal_projectId_expiresAt_idx" ON "reader_problem_dismissal"("projectId", "expiresAt");

-- AddForeignKey
ALTER TABLE "reader_problem_dismissal" ADD CONSTRAINT "reader_problem_dismissal_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
