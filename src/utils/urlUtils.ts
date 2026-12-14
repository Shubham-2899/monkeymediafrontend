/**
 * Ensures a URL has an explicit http:// or https:// scheme.
 * Without a scheme, links pasted into HTML resolve relative to the portal origin
 * (e.g. mailing.raspixmedia.com/domain.com/...) and break in email clients.
 * Explicit http:// is preserved so HTTP-only or IP-based endpoints keep working.
 */
export function ensureHttpProtocol(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  return `https://${trimmed}`;
}

/**
 * Normalizes a tracking/server base domain so it always has a scheme
 * and no trailing slashes (prevents double slashes like "//content" in Open Track links).
 */
export function normalizeBaseDomain(rawDomain: string): string {
  const withProtocol = ensureHttpProtocol(rawDomain);
  return withProtocol.replace(/\/+$/, "");
}
