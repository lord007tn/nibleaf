import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

const restoreDrill = { title: 'Self-host restore drill failures', subject: 'Restore drill' };
const runGh = (args, input) => execFileSync('gh', args, { input, encoding: 'utf8' });

export const reportRestoreFailure = ({ repository, runUrl, log, title = restoreDrill.title, subject = restoreDrill.subject }, gh = runGh) => {
  if (!repository || !runUrl) throw new Error('Repository and run URL are required.');
  const issues = JSON.parse(
    gh([
      'issue',
      'list',
      '--repo',
      repository,
      '--state',
      'all',
      '--search',
      `"${title}" in:title`,
      '--limit',
      '100',
      '--json',
      'number,title,state',
    ]),
  );
  const issue = issues.filter((entry) => entry.title === title).sort((a, b) => a.number - b.number)[0];
  const output = Buffer.from(stripVTControlCharacters(log ?? ''))
    .subarray(-45_000)
    .toString('utf8')
    .replaceAll('~~~', '---');
  const details = output
    ? `The workflow artifact contains the full receipt.\n\n~~~text\n${output}\n~~~`
    : 'Inspect the failed steps in the linked run.';
  const body = `${subject} failed: ${runUrl}\n\n${details}\n`;
  if (issue) {
    if (issue.state === 'CLOSED') gh(['issue', 'reopen', String(issue.number), '--repo', repository]);
    gh(['issue', 'comment', String(issue.number), '--repo', repository, '--body-file', '-'], body);
  } else {
    gh(['issue', 'create', '--repo', repository, '--title', title, '--body-file', '-'], body);
  }
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = process.env.RESTORE_DRILL_LOG;
  reportRestoreFailure({
    repository: process.env.GITHUB_REPOSITORY,
    runUrl: process.env.RESTORE_DRILL_RUN_URL,
    // Release acceptance keeps its own tracking issue.
    title: process.env.TRACKING_ISSUE_TITLE,
    subject: process.env.TRACKING_ISSUE_SUBJECT,
    log: path && existsSync(path) ? readFileSync(path, 'utf8') : undefined,
  });
}
