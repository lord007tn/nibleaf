import { createHmac } from 'node:crypto';
import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { describe, expect, it, vi } from 'vitest';

/**
 * What the server's file check relies on (`isSiteMemberOrThrow` in the server's
 * reader-access.ts): a session lookup fails with a 5xx error only when the
 * session can't be read, and never because of what a visitor sends. A cookie
 * without this server's signature ends the lookup before the database is asked.
 */
const secret = 'session-lookup-test-secret-0123456789';
const setup = () => {
  const store = memoryAdapter({ user: [], session: [], account: [], verification: [] });
  const auth = betterAuth({
    baseURL: 'https://app.example.test',
    secret,
    logger: { disabled: true },
    database: (options: Parameters<typeof store>[0]) => {
      const adapter = store(options);
      const away = async () => {
        reads();
        throw new Error('database is away');
      };
      return { ...adapter, findOne: away, findMany: away };
    },
  });
  const reads = vi.fn();
  const lookUp = (cookie: string) => auth.api.getSession({ headers: new Headers({ cookie }) });
  return { reads, lookUp };
};
const NAME = '__Secure-better-auth.session_token';

describe('a session lookup while the database is away', () => {
  it.each([
    ['no cookie value', `${NAME}=`],
    ['no signature', `${NAME}=token`],
    ['a wrong signature', `${NAME}=token.${'A'.repeat(43)}=`],
    ['a signature that is not base64', `${NAME}=token.${'!'.repeat(43)}=`],
    ['broken percent-encoding', `${NAME}=%E0%A4%A.%zz`],
    ['control characters and quotes', `${NAME}="\u0001;;=;`],
    ['a broken session data cookie', `${NAME}=token; __Secure-better-auth.session_data={"not":json; __Secure-better-auth.session_data.0=%%%`],
  ])('reads %s as no session, without asking the database', async (_case, cookie) => {
    const { reads, lookUp } = setup();
    await expect(lookUp(cookie)).resolves.toBeNull();
    expect(reads).not.toHaveBeenCalled();
  });

  it('fails with a server error for a cookie this server signed', async () => {
    const { reads, lookUp } = setup();
    await expect(
      lookUp(`${NAME}=${encodeURIComponent(`token.${createHmac('sha256', secret).update('token').digest('base64')}`)}`),
    ).rejects.toMatchObject({ statusCode: 500 });
    expect(reads).toHaveBeenCalled();
  });
});
