function parseIpv4Quad(hostname: string): [number, number, number, number] | null {
  const parts = hostname.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith('0')) return null; // Reject octal-like ambiguity
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

function isBlockedIpv4(octets: [number, number, number, number]): boolean {
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && octets[2] === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && octets[2] === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a === 198 && b === 51 && octets[2] === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && octets[2] === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast & reserved (224.0.0.0/4 + 240.0.0.0/4)
  return false;
}

function expandIpv6ToWords(raw: string): number[] | null {
  let addr = raw.toLowerCase();
  const zoneIdx = addr.indexOf('%');
  if (zoneIdx !== -1) {
    addr = addr.slice(0, zoneIdx);
  }
  if (!addr) return null;

  // Handle embedded IPv4 suffix like ::ffff:127.0.0.1
  const lastColon = addr.lastIndexOf(':');
  if (lastColon !== -1 && addr.slice(lastColon + 1).includes('.')) {
    const ipv4 = parseIpv4Quad(addr.slice(lastColon + 1));
    if (!ipv4) return null;
    const hi = ((ipv4[0] << 8) | ipv4[1]).toString(16);
    const lo = ((ipv4[2] << 8) | ipv4[3]).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = addr.split('::');
  if (doubleColonParts.length > 2) return null;

  const left = doubleColonParts[0] ? doubleColonParts[0].split(':') : [];
  const right = doubleColonParts.length === 2 && doubleColonParts[1] ? doubleColonParts[1].split(':') : [];

  if (doubleColonParts.length === 1 && left.length !== 8) return null;
  if (doubleColonParts.length === 2 && left.length + right.length >= 8) return null;

  const missing = doubleColonParts.length === 2 ? 8 - (left.length + right.length) : 0;
  const allGroups = [...left, ...Array<string>(missing).fill('0'), ...right];
  if (allGroups.length !== 8) return null;

  const words: number[] = [];
  for (const g of allGroups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    words.push(parseInt(g, 16));
  }
  return words;
}

function wordsToIpv4(hiWord: number, loWord: number): [number, number, number, number] {
  return [(hiWord >> 8) & 0xff, hiWord & 0xff, (loWord >> 8) & 0xff, loWord & 0xff];
}

function isBlockedIpv6(hostname: string): boolean {
  const clean = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  const words = expandIpv6ToWords(clean);
  if (!words) return false;

  const isAllZeroPrefix96 =
    words[0] === 0 &&
    words[1] === 0 &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    words[5] === 0;

  // ::/96 (includes :: unspecified, ::1 loopback, and deprecated IPv4-compatible IPv6 ::w.x.y.z)
  if (isAllZeroPrefix96) {
    if (words[6] === 0 && (words[7] === 0 || words[7] === 1)) {
      return true;
    }
    if (isBlockedIpv4(wordsToIpv4(words[6], words[7]))) {
      return true;
    }
  }

  // 100::/64 (Discard-Only Address Block, RFC 6666)
  if (words[0] === 0x0100 && words[1] === 0 && words[2] === 0 && words[3] === 0) {
    return true;
  }

  // fc00::/7 (Unique Local Address: fc00..fdff)
  if ((words[0] & 0xfe00) === 0xfc00) {
    return true;
  }

  // fe80::/10 (Link-local)
  if ((words[0] & 0xffc0) === 0xfe80) {
    return true;
  }

  // fec0::/10 (Deprecated site-local)
  if ((words[0] & 0xffc0) === 0xfec0) {
    return true;
  }

  // ff00::/8 (Multicast)
  if ((words[0] & 0xff00) === 0xff00) {
    return true;
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6)
  if (
    words[0] === 0 &&
    words[1] === 0 &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    words[5] === 0xffff
  ) {
    return isBlockedIpv4(wordsToIpv4(words[6], words[7]));
  }

  // ::ffff:0:0:0/96 (SIIT IPv4-translated, RFC 2765)
  if (
    words[0] === 0 &&
    words[1] === 0 &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0xffff &&
    words[5] === 0
  ) {
    return isBlockedIpv4(wordsToIpv4(words[6], words[7]));
  }

  // 64:ff9b::/96 (NAT64 Well-Known Prefix, RFC 6052)
  if (
    words[0] === 0x0064 &&
    words[1] === 0xff9b &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    words[5] === 0
  ) {
    return isBlockedIpv4(wordsToIpv4(words[6], words[7]));
  }

  // 64:ff9b:1::/48 (NAT64 Local-Use Prefix, RFC 8215)
  if (words[0] === 0x0064 && words[1] === 0xff9b && words[2] === 0x0001) {
    return true;
  }

  // 2002::/16 (6to4 — embedded IPv4 in words[1], words[2])
  if (words[0] === 0x2002) {
    return isBlockedIpv4(wordsToIpv4(words[1], words[2]));
  }

  // 2001::/32 (Teredo — client IPv4 obfuscated via bitwise NOT in words[6], words[7])
  if (words[0] === 0x2001 && words[1] === 0x0000) {
    return isBlockedIpv4(wordsToIpv4(words[6] ^ 0xffff, words[7] ^ 0xffff));
  }

  return false;
}

export class SsrfValidationError extends Error {
  readonly code = 'SSRF_BLOCKED';
  constructor(message: string) {
    super(message);
    this.name = 'SsrfValidationError';
  }
}

export function validateExternalUrl(rawUrl: string, fieldName = 'url'): URL {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new SsrfValidationError(`${fieldName} is required`);
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new SsrfValidationError(`${fieldName} is not a valid URL`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SsrfValidationError(`${fieldName} must use http or https protocol`);
  }

  if (parsed.username || parsed.password) {
    throw new SsrfValidationError(`${fieldName} must not contain embedded credentials`);
  }

  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (!host) {
    throw new SsrfValidationError(`${fieldName} must include a hostname`);
  }

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new SsrfValidationError(`${fieldName} points to a blocked local/internal host`);
  }

  // Reject single-integer or hex/octal obfuscated IPv4 hostnames (e.g., 2130706433, 0x7f000001)
  if (/^(0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(host)) {
    throw new SsrfValidationError(`${fieldName} must use a standard domain name or dotted IPv4 address`);
  }

  const ipv4 = parseIpv4Quad(host);
  if (ipv4) {
    if (isBlockedIpv4(ipv4)) {
      throw new SsrfValidationError(`${fieldName} points to a blocked private/loopback/link-local IPv4 range`);
    }
    return parsed;
  }

  if (host.includes(':') || parsed.hostname.startsWith('[')) {
    if (isBlockedIpv6(parsed.hostname)) {
      throw new SsrfValidationError(`${fieldName} points to a blocked private/loopback/link-local IPv6 range`);
    }
  }

  return parsed;
}

export function isIpLiteralHost(hostname: string): boolean {
  const clean =
    hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  if (parseIpv4Quad(clean)) return true;
  return clean.includes(':') && expandIpv6ToWords(clean) !== null;
}

export function isBlockedIpAddress(value: string): boolean {
  const clean = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value;
  const ipv4 = parseIpv4Quad(clean);
  if (ipv4) return isBlockedIpv4(ipv4);
  if (clean.includes(':')) return isBlockedIpv6(clean);
  return false;
}

/**
 * Resolves a hostname to its IP addresses (A + AAAA). Rejections with a non-Ssrf error are treated
 * as resolver network errors and fail open; private/reserved answers are handled by the caller.
 */
export type DnsResolver = (hostname: string) => Promise<string[]>;

export class DnsResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DnsResolutionError';
  }
}

/** One record family resolved while the other failed: fail CLOSED so the unknown family cannot hide a private IP. */
export class DnsPartialResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DnsPartialResolutionError';
  }
}

export const DOH_ENDPOINT = 'https://cloudflare-dns.com/dns-query';
const DOH_TIMEOUT_MS = 3_000;

async function queryDoh(hostname: string, type: 'A' | 'AAAA'): Promise<string[]> {
  const url = `${DOH_ENDPOINT}?name=${encodeURIComponent(hostname)}&type=${type}`;
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { accept: 'application/dns-json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(DOH_TIMEOUT_MS),
    });
  } catch (err) {
    throw new DnsResolutionError(
      `DNS-over-HTTPS request failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!res.ok) {
    throw new DnsResolutionError(`DNS-over-HTTPS returned HTTP ${res.status}`);
  }
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new DnsResolutionError('DNS-over-HTTPS returned invalid JSON');
  }
  if (!json || typeof json !== 'object') {
    throw new DnsResolutionError('DNS-over-HTTPS returned an unexpected payload');
  }
  const dnsStatus = (json as { Status?: unknown }).Status;
  // Status 0 = NOERROR. NXDOMAIN/SERVFAIL/REFUSED etc. mean the answer is not authoritative:
  // treat it as a resolver failure so callers fail open instead of silently treating it as "no IPs".
  if (typeof dnsStatus === 'number' && dnsStatus !== 0) {
    throw new DnsResolutionError(`DNS-over-HTTPS returned DNS status ${dnsStatus}`);
  }
  const answer = (json as { Answer?: unknown }).Answer;
  if (!Array.isArray(answer)) return [];
  const expectedType = type === 'A' ? 1 : 28;
  const ips: string[] = [];
  for (const entry of answer) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as { type?: unknown; data?: unknown };
    if (record.type === expectedType && typeof record.data === 'string') {
      ips.push(record.data);
    }
  }
  return ips;
}

/**
 * Default DNS-over-HTTPS resolver. Queries both A and AAAA records. Fails with DnsResolutionError
 * only when both queries fail (network/HTTP/protocol error), so callers can fail open on resolver
 * outages while still blocking any private/reserved answer that was successfully resolved.
 */
export async function defaultDohResolver(hostname: string): Promise<string[]> {
  const results = await Promise.allSettled([queryDoh(hostname, 'A'), queryDoh(hostname, 'AAAA')]);
  const answers: string[] = [];
  let errorCount = 0;
  for (const result of results) {
    if (result.status === 'fulfilled') {
      answers.push(...result.value);
    } else {
      errorCount += 1;
    }
  }
  if (errorCount === results.length) {
    // Complete resolver outage: callers fail open (the subsequent fetch would fail anyway).
    throw new DnsResolutionError(`DNS-over-HTTPS resolution failed for "${hostname}"`);
  }
  if (errorCount > 0) {
    // Partial failure (e.g. A timed out while AAAA had no record) must not silently pass: the
    // missing family could resolve to a private address. Fail closed for safety.
    throw new DnsPartialResolutionError(
      `DNS-over-HTTPS could not resolve both A and AAAA for "${hostname}"`,
    );
  }
  return answers;
}

let activeDnsResolver: DnsResolver = defaultDohResolver;

export function setDnsResolver(resolver: DnsResolver | null): void {
  activeDnsResolver = resolver ?? defaultDohResolver;
}

export function getDnsResolver(): DnsResolver {
  return activeDnsResolver;
}

async function validateHostnameResolution(
  hostname: string,
  fieldName: string,
  resolver: DnsResolver,
): Promise<void> {
  const host = hostname.toLowerCase().replace(/\.+$/, '');
  if (!host || isIpLiteralHost(host)) return;

  let answers: string[];
  try {
    answers = await resolver(host);
  } catch (err) {
    if (err instanceof SsrfValidationError) throw err;
    if (err instanceof DnsPartialResolutionError) {
      throw new SsrfValidationError(
        `${fieldName} hostname "${host}" could not be fully resolved (DNS-over-HTTPS partial failure)`,
      );
    }
    // Complete resolver outage: fail open (fetch will still fail if DNS is unavailable).
    return;
  }
  if (!Array.isArray(answers)) return;
  for (const answer of answers) {
    if (typeof answer === 'string' && isBlockedIpAddress(answer)) {
      throw new SsrfValidationError(
        `${fieldName} hostname "${host}" resolves to a blocked private/loopback/reserved address`,
      );
    }
  }
}

/**
 * Synchronous literal/URL validation followed by async DNS-over-HTTPS resolution of non-literal
 * hostnames. Private/reserved DNS answers are blocked; resolver network errors fail open.
 */
export async function validateExternalUrlAsync(
  rawUrl: string,
  fieldName = 'url',
  options: { resolver?: DnsResolver } = {},
): Promise<URL> {
  const parsed = validateExternalUrl(rawUrl, fieldName);
  const resolver = options.resolver ?? activeDnsResolver;
  await validateHostnameResolution(parsed.hostname, fieldName, resolver);
  return parsed;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
export const MAX_FETCH_REDIRECTS = 3;

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxRedirects?: number;
  fieldName?: string;
  resolver?: DnsResolver;
}

/**
 * SSRF-safe fetch: validates the initial URL + DNS answers, follows redirects manually (at most
 * `maxRedirects`, default 3) validating and DNS-resolving every Location target, and never lets the
 * runtime auto-follow a redirect to an internal address.
 */
export async function safeFetchWithRedirects(
  input: string | URL,
  init: RequestInit = {},
  options: SafeFetchOptions = {},
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const maxRedirects = options.maxRedirects ?? MAX_FETCH_REDIRECTS;
  const fieldName = options.fieldName ?? 'url';
  const resolver = options.resolver ?? activeDnsResolver;
  const signal = init.signal ?? AbortSignal.timeout(timeoutMs);

  let currentUrl = await validateExternalUrlAsync(input.toString(), fieldName, { resolver });
  let method = (init.method ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  let body: BodyInit | null | undefined = init.body;
  let redirects = 0;

  for (;;) {
    const res = await fetch(currentUrl.toString(), {
      ...init,
      method,
      headers,
      body,
      redirect: 'manual',
      signal,
    });

    if (!REDIRECT_STATUSES.has(res.status)) {
      return res;
    }

    const location = res.headers.get('location');
    if (!location) {
      return res;
    }

    if (redirects >= maxRedirects) {
      try {
        await res.body?.cancel();
      } catch {
        // Ignore body cancellation errors
      }
      throw new SsrfValidationError(`${fieldName} exceeded the maximum of ${maxRedirects} redirects`);
    }

    let resolvedLocation: URL;
    try {
      resolvedLocation = new URL(location, currentUrl);
    } catch {
      throw new SsrfValidationError(`${fieldName} redirect location is not a valid URL`);
    }
    const nextUrl = await validateExternalUrlAsync(
      resolvedLocation.toString(),
      `${fieldName} redirect`,
      { resolver },
    );

    // Fetch semantics: 303 switches non-GET/HEAD to GET; 301/302 only rewrite POST to GET
    // (a PUT webhook must keep its method and body when a trailing-slash redirect hits).
    if (res.status === 303 && method !== 'GET' && method !== 'HEAD') {
      method = 'GET';
      body = undefined;
      headers.delete('content-type');
      headers.delete('content-length');
    } else if ((res.status === 301 || res.status === 302) && method === 'POST') {
      method = 'GET';
      body = undefined;
      headers.delete('content-type');
      headers.delete('content-length');
    }

    // Never forward credentials or custom headers to a different origin after a redirect.
    if (nextUrl.origin !== currentUrl.origin) {
      const safeHeaders = new Set(['content-type', 'accept', 'user-agent']);
      for (const headerName of [...headers.keys()]) {
        if (!safeHeaders.has(headerName.toLowerCase())) {
          headers.delete(headerName);
        }
      }
    }

    try {
      await res.body?.cancel();
    } catch {
      // Ignore body cancellation errors
    }

    currentUrl = nextUrl;
    redirects += 1;
  }
}
