-- CreateTable
CREATE TABLE "change_proposal" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "pageId" TEXT NOT NULL,
    "pagePath" TEXT NOT NULL,
    "languageCode" TEXT NOT NULL,
    "baseVersion" INTEGER NOT NULL,
    "baseTitle" TEXT NOT NULL,
    "baseDescription" TEXT,
    "baseContent" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "content" TEXT NOT NULL,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "authorId" TEXT,
    "reviewerId" TEXT,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "deploymentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "change_proposal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "change_proposal_event" (
    "id" TEXT NOT NULL,
    "proposalId" TEXT NOT NULL,
    "userId" TEXT,
    "type" TEXT NOT NULL,
    "body" TEXT,
    "revision" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "change_proposal_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "change_proposal_projectId_status_updatedAt_idx" ON "change_proposal"("projectId", "status", "updatedAt");

-- CreateIndex
CREATE INDEX "change_proposal_authorId_idx" ON "change_proposal"("authorId");

-- CreateIndex
CREATE INDEX "change_proposal_reviewerId_idx" ON "change_proposal"("reviewerId");

-- CreateIndex
CREATE INDEX "change_proposal_approvedById_idx" ON "change_proposal"("approvedById");

-- CreateIndex
CREATE INDEX "change_proposal_deploymentId_idx" ON "change_proposal"("deploymentId");

-- CreateIndex
CREATE INDEX "change_proposal_event_proposalId_createdAt_idx" ON "change_proposal_event"("proposalId", "createdAt");

-- CreateIndex
CREATE INDEX "change_proposal_event_userId_idx" ON "change_proposal_event"("userId");

-- AddForeignKey
ALTER TABLE "change_proposal" ADD CONSTRAINT "change_proposal_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_proposal" ADD CONSTRAINT "change_proposal_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_proposal" ADD CONSTRAINT "change_proposal_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_proposal" ADD CONSTRAINT "change_proposal_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_proposal" ADD CONSTRAINT "change_proposal_deploymentId_fkey" FOREIGN KEY ("deploymentId") REFERENCES "deployment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_proposal_event" ADD CONSTRAINT "change_proposal_event_proposalId_fkey" FOREIGN KEY ("proposalId") REFERENCES "change_proposal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_proposal_event" ADD CONSTRAINT "change_proposal_event_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

