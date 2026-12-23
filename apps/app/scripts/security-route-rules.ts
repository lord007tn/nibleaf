import { readdirSync } from 'node:fs';

/**
 * The paths Nitro answers without the app's server entry: files in `public/`,
 * the client build, and the API and OAuth proxies. They take
 * `X-Frame-Options` from their own route rules.
 *
 * It can't sit on `/**` with the other security headers: Nitro writes a route
 * rule's headers over the ones the server entry chose, and one kind of page
 * (a site's help panel, src/server.ts) must go out without it. Every page is
 * the server entry's, which sets the header itself.
 */
export function frameGuardRules(publicDir: string | URL, ownPaths: readonly string[]): Record<string, { headers: Record<string, string> }> {
  const publicPaths = readdirSync(publicDir, { withFileTypes: true }).map((entry) => (entry.isDirectory() ? `/${entry.name}/**` : `/${entry.name}`));
  return Object.fromEntries([...publicPaths, ...ownPaths].map((path) => [path, { headers: { 'X-Frame-Options': 'SAMEORIGIN' } }]));
}
