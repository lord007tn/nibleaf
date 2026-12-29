-- Mark the versions a content import is still filling, so they are not listed,
-- published or edited. The value is when the import last reported it was running;
-- NULL is an ordinary version. Nullable without a default: existing rows are not
-- rewritten and the previous release can keep inserting versions.
ALTER TABLE "branch" ADD COLUMN "importStagingAt" TIMESTAMP(3);
