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
  'git:interrupted': 'failures.git',
  'git:failed': 'failures.git',
} as const;

export type GitFailureCode = keyof typeof gitFailureKeys;
export const isGitFailureCode = (value: string): value is GitFailureCode => Object.hasOwn(gitFailureKeys, value);
