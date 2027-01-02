-- nibleaf-migration: contract The previous release only reads by connection and head branch. Those reads still work without uniqueness.
BEGIN;
DROP INDEX "git_pull_request_connectionId_headBranch_key";
CREATE INDEX "git_pull_request_connectionId_headBranch_idx" ON "git_pull_request"("connectionId", "headBranch");
COMMIT;
