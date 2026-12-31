/** One bare address: dot-separated words, then at least two domain labels of 1–63 characters. */
const PLAIN_EMAIL = /^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
// A literal marker here would itself be replaced during startup.
const RESERVED_MARKER = /nibleaf-runtime-[a-z]+\.invalid/i;

export function plainEmail(raw = '') {
  const value = raw.trim();
  if (value.length > 254 || value.indexOf('@') > 64 || RESERVED_MARKER.test(value)) return;
  return PLAIN_EMAIL.test(value) ? value : undefined;
}

export function legalUrl(raw = '') {
  const value = raw.trim();
  // Startup inserts the value directly into generated JS string literals.
  if (!/^https:\/\/[^/?#]/i.test(value) || /[\s,\p{Cc}"'<>`\\]|\$\{/u.test(value) || value.slice(8).includes('://') || RESERVED_MARKER.test(value))
    return;
  try {
    const url = new URL(value);
    if (!url.username && !url.password && !RESERVED_MARKER.test(url.href)) return value;
  } catch {
    // Invalid optional settings fall back to the built-in page.
  }
}

export function optionalSetting(name, raw, parse) {
  const value = parse(raw);
  if (!value && raw?.trim()) {
    const expected = parse === plainEmail ? 'a plain email address' : 'an absolute HTTPS URL';
    console.warn(`[nibleaf] ${name} is not ${expected}; ignoring it.`);
  }
  return value;
}
