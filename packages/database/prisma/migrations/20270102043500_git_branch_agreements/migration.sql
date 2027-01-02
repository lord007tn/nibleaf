CREATE TABLE "git_branch_agreement" (
    "connectionId" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "content" TEXT,
    "deleted" BOOLEAN NOT NULL,
    CONSTRAINT "git_branch_agreement_pkey" PRIMARY KEY ("connectionId", "branch", "path"),
    CONSTRAINT "git_branch_agreement_content_check" CHECK ("deleted" = ("content" IS NULL)),
    CONSTRAINT "git_branch_agreement_connectionId_fkey" FOREIGN KEY ("connectionId")
        REFERENCES "git_connection"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
