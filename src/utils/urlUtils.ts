const EXPLICIT_SCHEME_REGEX = /^[a-z][a-z0-9+.-]*:/i;
const BARE_DOMAIN_REGEX =
  /^(?:\/\/)?(?:(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}|(?:\d{1,3}\.){3}\d{1,3})(?::\d+)?(?:[/?#].*)?$/i;
const FILE_EXTENSION_ONLY_REGEX =
  /^[^/?#]+\.(?:html?|php|aspx?|jsp|pdf|png|jpe?g|gif|svg|webp|css|js|json|xml|txt|csv|zip)$/i;

const ANCHOR_HREF_REGEX =
  /(<a\b[^>]*?\s+href\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi;

/**
 * Ensures a URL has an explicit http:// or https:// scheme.
 * Prepends https:// (or https: for protocol-relative //) when missing.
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
 * and no trailing slashes (e.g. "thunderolive.info/" -> "https://thunderolive.info").
 */
export function normalizeBaseDomain(rawDomain: string): string {
  const withProtocol = ensureHttpProtocol(rawDomain);
  return withProtocol.replace(/\/+$/, "");
}

/**
 * Returns true if an anchor href looks like a bare domain/IP URL missing
 * http:// or https:// (e.g. "thunderolive.info/abc" or "//thunderolive.info/abc"),
 * while ignoring valid schemes, anchors, relative paths, and template variables.
 */
export function isBareDomainHref(rawHref: string): boolean {
  const trimmed = rawHref.trim();
  if (!trimmed) return false;
  if (EXPLICIT_SCHEME_REGEX.test(trimmed)) return false;
  if (/^[{[#<%$]/.test(trimmed)) return false;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return false;
  if (/[{}\s]/.test(trimmed)) return false;
  if (FILE_EXTENSION_ONLY_REGEX.test(trimmed)) return false;

  return BARE_DOMAIN_REGEX.test(trimmed);
}

/**
 * Finds all <a href="..."> values in HTML that point to bare domains without a protocol.
 */
export function findBareDomainLinksInHtml(html: string): string[] {
  if (!html) return [];
  const matches: string[] = [];
  ANCHOR_HREF_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = ANCHOR_HREF_REGEX.exec(html)) !== null) {
    const href = match[2] ?? match[3] ?? "";
    if (isBareDomainHref(href)) {
      matches.push(href.trim());
    }
  }
  return matches;
}

/**
 * Prepends https:// to any bare-domain <a href="..."> links in HTML so they
 * never resolve as relative paths on the portal origin or break in email clients.
 */
export function normalizeBareDomainLinksInHtml(html: string): {
  html: string;
  fixedCount: number;
} {
  if (!html) return { html, fixedCount: 0 };
  let fixedCount = 0;

  const updated = html.replace(
    ANCHOR_HREF_REGEX,
    (fullMatch, prefix: string, dqVal?: string, sqVal?: string) => {
      const quote = dqVal !== undefined ? '"' : "'";
      const rawHref = dqVal ?? sqVal ?? "";
      if (!isBareDomainHref(rawHref)) {
        return fullMatch;
      }
      fixedCount += 1;
      const fixedHref = ensureHttpProtocol(rawHref);
      return `${prefix}${quote}${fixedHref}${quote}`;
    }
  );

  return { html: updated, fixedCount };
}

/**
 * Prepares HTML for safe in-app preview by normalizing bare-domain links
 * and adding <base target="_blank" /> if not already present so clicked links
 * open in a new tab instead of navigating inside the preview frame.
 */
export function buildTemplatePreviewHtml(rawHtml: string): string {
  const { html } = normalizeBareDomainLinksInHtml(rawHtml);
  if (!html || /<base\b/i.test(html)) {
    return html;
  }
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (headTag) => `${headTag}<base target="_blank" />`);
  }
  return `<base target="_blank" />${html}`;
}
