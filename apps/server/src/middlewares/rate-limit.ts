import { timingSafeEqual } from 'node:crypto';
import { isIPv6, SocketAddress } from 'node:net';
import { getConnInfo } from '@hono/node-server/conninfo';
import { filterForwardingHeaders } from '@nibleaf/shared/trusted-proxy';
import type { Context, MiddlewareHandler } from 'hono';
import { AppError } from '@/errors';
import { clientIpFromForwardedFor, isPrivateIp, normalizeIp } from '@/lib/client-ip';
import { envExtras } from '@/lib/env-extras';
import type { HonoEnv } from '@/lib/hono/context';

interface RateLimitOptions {
  /** Sliding window length in milliseconds. */
  windowMs: number;
  /** Maximum number of requests allowed per client within the window. */
  max: number;
  /** Match Better Auth's reset after a full window without an accepted request. */
  resetAfterLast?: boolean;
  /** Override the default trusted client-IP bucket, e.g. for authenticated user limits. */
  key?: (ctx: Context<HonoEnv>) => string;
  /** Called on a refusal, at most once per client per window (so a flood can't
   *  amplify it), before the 429 is sent. Its failures are ignored. */
  onLimited?: (ctx: Context<HonoEnv>) => Promise<void> | void;
}

/** Hard bound on distinct client buckets kept in memory per limiter instance —
 *  a spoofed-IP flood evicts the oldest buckets instead of growing the heap. */
const MAX_TRACKED_KEYS = 10_000;

/** Constant-time secret comparison — `===` short-circuits on the first differing
 *  byte, leaking a timing oracle on a value that gates a trust decision. */
const secretMatches = (candidate: string | undefined, secret: string): boolean => {
  if (!candidate) {
    return false;
  }
  const a = Buffer.from(candidate);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
};

/** The direct TCP peer of this request, or null when the runtime exposes no
 *  socket info (e.g. tests invoking app.fetch directly). */
const socketAddress = (ctx: Context<HonoEnv>): string | null => {
  try {
    return getConnInfo(ctx).remote.address ?? null;
  } catch {
    return null;
  }
};

export function prepareForwardingHeaders(ctx: Context<HonoEnv>) {
  const cached = ctx.get('socketPeer');
  if (cached !== undefined) return cached;
  const peer = socketAddress(ctx);
  filterForwardingHeaders(ctx.req.raw.headers, peer, envExtras.TRUSTED_PROXY_ADDRESSES);
  ctx.set('socketPeer', peer);
  return peer;
}

/**
 * Resolve the rate-limit bucket key for a request. Priority:
 *  1. `x-nibleaf-client-ip` — set by our own app SSR proxy, which knows the
 *     real visitor IP (SSR loader fetches otherwise all originate from the app
 *     container's address and would share one bucket). The app's nitro /api
 *     proxy forwards browser-supplied headers, so a private peer alone is NOT
 *     proof the hint came from our SSR code — the hint is only honoured when
 *     INTERNAL_API_SECRET is configured AND the request carries the matching
 *     `x-nibleaf-internal` header (plus a private direct peer).
 *  2. `x-forwarded-for` — configured trust boundary (see lib/client-ip.ts).
 *  3. The actual socket remote address (direct connections / dev).
 * Never a shared constant: worst case is 'unknown', which only happens when a
 * runtime has neither headers nor socket info.
 */
const clientAddress = (ctx: Context<HonoEnv>): string => {
  const peer = prepareForwardingHeaders(ctx);
  const hinted = ctx.req.header('x-nibleaf-client-ip')?.trim();
  const secret = envExtras.INTERNAL_API_SECRET;
  const trustedInternal = Boolean(secret) && secretMatches(ctx.req.header('x-nibleaf-internal'), secret as string);
  if (hinted && trustedInternal && peer && isPrivateIp(peer)) {
    return hinted;
  }
  const forwarded = clientIpFromForwardedFor(ctx.req.header('x-forwarded-for'), envExtras.TRUSTED_PROXY_HOPS);
  if (forwarded) {
    return forwarded;
  }
  return peer ?? 'unknown';
};

/** Share one budget per IPv6 /64, including compressed forms. Node formats
 * mapped addresses with a dotted IPv4 tail even for hexadecimal input. */
export const resolveClientKey = (ctx: Context<HonoEnv>): string => {
  const ip = normalizeIp(clientAddress(ctx));
  if (!isIPv6(ip)) return ip;
  const address = new SocketAddress({ address: ip, family: 'ipv6' }).address;
  if (address.startsWith('::ffff:') && address.includes('.')) return address.slice(7);
  const [left, right] = address.split('::');
  const head = left ? left.split(':') : [];
  const tail = right ? right.split(':') : [];
  const groups = [...head, ...new Array(8 - head.length - tail.length).fill('0'), ...tail];
  return `${groups.slice(0, 4).join(':')}::/64`;
};

/**
 * Lightweight in-memory sliding-window rate limiter (no external deps).
 *
 * NOTE: state is per-instance — behind multiple replicas each process tracks its
 * own counters, so the effective limit scales with instance count. Use a
 * Redis-backed limiter for accurate enforcement across a multi-instance deployment.
 */
const createWindow = ({ windowMs, max, resetAfterLast, onLimited, key: bucketKey = resolveClientKey }: RateLimitOptions) => {
  const hits = new Map<string, number[]>();
  /** When each client's refusal was last reported to `onLimited`. */
  const reported = new Map<string, number>();

  // Periodically drop buckets with no in-window activity so idle clients don't
  // accumulate forever. unref() keeps the timer from holding the process open.
  const sweep = () => {
    const cutoff = Date.now() - windowMs;
    for (const [key, stamps] of hits) {
      if ((stamps[stamps.length - 1] ?? 0) <= cutoff) {
        hits.delete(key);
      }
    }
    for (const [key, at] of reported) {
      if (at <= cutoff) {
        reported.delete(key);
      }
    }
  };
  setInterval(sweep, Math.max(windowMs, 30_000)).unref();

  return (ctx: Context<HonoEnv>, now: number) => {
    const key = bucketKey(ctx);
    const cutoff = now - windowMs;

    const recent = (hits.get(key) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= max) {
      let report: Promise<unknown> | undefined;
      if (onLimited && (reported.get(key) ?? 0) <= cutoff) {
        if (!reported.has(key) && reported.size >= MAX_TRACKED_KEYS) {
          const oldest = reported.keys().next();
          if (!oldest.done) {
            reported.delete(oldest.value);
          }
        }
        reported.set(key, now);
        report = Promise.resolve()
          .then(() => onLimited(ctx))
          .catch(() => undefined);
      }
      const retrySeconds = Math.max(1, Math.ceil(((recent[0] ?? now) + windowMs - now) / 1000));
      return { retrySeconds, report };
    }

    return () => {
      // Bound the map even between sweeps: evict the oldest-tracked bucket, not the new one.
      if (!hits.has(key) && hits.size >= MAX_TRACKED_KEYS) {
        const oldest = hits.keys().next();
        if (!oldest.done) {
          hits.delete(oldest.value);
        }
      }

      // An idle window expires all accepted hits together, including earlier ones.
      if (resetAfterLast) recent.fill(now);
      recent.push(now);
      hits.set(key, recent);
    };
  };
};

// Check all windows before recording any hit. No await between admission and
// commit, so simultaneous requests cannot take the same remaining slot.
export const rateLimit = (...rules: RateLimitOptions[]): MiddlewareHandler<HonoEnv> => {
  const windows = rules.map(createWindow);
  return async (ctx, next) => {
    const now = Date.now();
    const commits: Array<() => void> = [];
    for (const check of windows) {
      const result = check(ctx, now);
      if (typeof result !== 'function') {
        if (result.report) await result.report;
        ctx.header('Retry-After', String(result.retrySeconds));
        throw new AppError({ code: 'http:rate_limited', message: 'Too many requests, please slow down.' });
      }
      commits.push(result);
    }
    for (const commit of commits) commit();
    await next();
  };
};
