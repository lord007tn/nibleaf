import { VIDEO_EMBED_ORIGINS } from '@nibleaf/shared/video-embeds';

/** Build the enforced HTML Content Security Policy for the dashboard,
 * marketing pages, and published sites. Anonymous marketing passes script hashes;
 * other HTML uses a per-response nonce. Cloudflare injects its
 * analytics beacon after the origin response, so its script host remains an
 * explicit source rather than relying on a nonce it cannot receive.
 * `frameAncestors`: the websites that may show this one response in a frame
 * (the help panel); none by default. */
export function contentSecurityPolicy(inlineScripts: string | readonly string[], frameAncestors: readonly string[] = []): string {
  const sources = typeof inlineScripts === 'string' ? `'nonce-${inlineScripts}'` : inlineScripts.join(' ');
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    ["frame-ancestors 'self'", ...frameAncestors].join(' '),
    "form-action 'self'",
    `script-src 'self' ${sources} https://static.cloudflareinsights.com https://www.googletagmanager.com https://plausible.io`,
    "script-src-attr 'none'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    // Operators may intentionally use an HTTP S3-compatible endpoint on an
    // HTTP-only private deployment. Mixed-content rules still block it on HTTPS.
    "img-src 'self' data: blob: https: http:",
    "media-src 'self' data: blob: https: http:",
    // The reader's video players load only after a click, and only from these
    // origins (@nibleaf/shared/video-embeds); the editor previews them too.
    `frame-src 'self' ${VIDEO_EMBED_ORIGINS.join(' ')}`,
    "connect-src 'self' https: http:",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
  ].join('; ');
}
