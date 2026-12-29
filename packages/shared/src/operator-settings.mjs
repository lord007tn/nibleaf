/** One bare address: dot-separated words, then at least two domain labels of 1–63 characters. */
const PLAIN_EMAIL = /^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
// A literal marker here would itself be replaced during startup.
const RESERVED_MARKER = /nibleaf-runtime-[a-z]+\.invalid/i;

export function plainEmail(raw = '') {
  const value = raw.trim();
  if (/[\r\n]/.test(raw) || value.length > 254 || value.indexOf('@') > 64 || RESERVED_MARKER.test(value)) return;
  return PLAIN_EMAIL.test(value) ? value : undefined;
}

export function legalUrl(raw = '') {
  // These values also replace markers inside generated JS string literals.
  if (/[\p{Cc}\p{Zl}\p{Zp}"'<>`\\]|\$\{/u.test(raw)) return;
  const value = raw.trim();
  if (!/^https:\/\/[^/?#\s]/i.test(value) || RESERVED_MARKER.test(value)) return;
  const url = URL.parse(value);
  if (!url || url.username || url.password || RESERVED_MARKER.test(url.href)) return;
  return value;
}

export function optionalSetting(name, raw, parse) {
  const value = parse(raw);
  if (!value && raw?.trim()) {
    const expected = parse === plainEmail ? 'a plain email address' : 'an absolute HTTPS URL';
    console.warn(`[nibleaf] ${name} is not ${expected}; ignoring it.`);
  }
  return value;
}
