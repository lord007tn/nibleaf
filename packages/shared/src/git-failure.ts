// Codes shared by stored Git failures and the dashboard. The values are existing message keys.
export const gitFailureKeys = {
  'git:access': 'failures.access',
  'git:conflict': 'failures.conflict',
  'git:connection': 'failures.connection',
  'git:timeout': 'failures.connection',
  'git:unavailable': 'failures.unavailable',
  'git:busy': 'auth.error.serverError',
  'git:rate-limited': 'error.rateLimited',
  'git:branch': 'settings.import.reason.repositoryNotFound',
  'git:folder': 'failures.git',
  'git:large': 'error.tooLarge',
  'git:page-limit': 'error.tooLarge',
  'git:size-unknown': 'failures.git',
  'git:last-read': 'failures.git',
  'git:theme': 'failures.git',
  'git:tree': 'failures.git',
  'git:total': 'failures.git',
  'git:files': 'failures.git',
  'git:markdown': 'failures.git',
  'git:drafts': 'failures.git',
  'git:empty': 'failures.git',
  'git:editing': 'failures.git',
  'git:settings-changed': 'failures.git',
  'git:retry': 'failures.git',
  'git:interrupted': 'failures.git',
  'git:failed': 'failures.git',
} as const;

export type GitFailureCode = keyof typeof gitFailureKeys;
export const isGitFailureCode = (value: string): value is GitFailureCode => Object.hasOwn(gitFailureKeys, value);
