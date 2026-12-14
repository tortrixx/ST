import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bindings } from '../../src/worker/env';
import {
  collectConfigSecrets,
  readResponseExcerpt,
  redactSecrets,
  truncateExcerpt,
} from '../../src/worker/notify/channel';
import { webhookAdapter } from '../../src/worker/notify/channels/webhook';
import { dispatchToChannel } from '../../src/worker/notify/dispatch';
import {
  DOH_ENDPOINT,
  SsrfValidationError,
  defaultDohResolver,
  safeFetchWithRedirects,
  setDnsResolver,
  validateExternalUrl,
  validateExternalUrlAsync,
  type DnsResolver,
} from '../../src/worker/notify/ssrf';
import { resetTestDnsResolver, usePublicTestDnsResolver } from './dns-fixture';
import { jsonRequest, setupAdmin } from './http-fixture';
import { MockD1Database } from './mock-d1';

const PUBLIC_IP = '93.184.216.34';

function publicResolver(overrides: Record<string, string[]> = {}): DnsResolver {
  return async (hostname) => overrides[hostname] ?? [PUBLIC_IP];
}

describe('SSRF hardening: IPv6 ranges, DNS-over-HTTPS, redirects, body caps, redaction', () => {
  beforeEach(() => {
    usePublicTestDnsResolver();
  });

  afterEach(() => {
    resetTestDnsResolver();
    vi.restoreAllMocks();
  });

  it('blocks fec0::/10 site-local IPv6 literals while allowing public IPv6', () => {
    const blocked = [
      'http://[fec0::1]/',
      'http://[fec0:0:0:0:0:0:0:1]/',
      'http://[feff:ffff:ffff:ffff:ffff:ffff:ffff:ffff]/',
      'http://[fd00::1]/',
      'http://[fe80::1]/',
      'http://[ff02::1]/',
    ];
    for (const url of blocked) {
      expect(() => validateExternalUrl(url), `expected blocked: ${url}`).toThrow(SsrfValidationError);
    }
    expect(validateExternalUrl('http://[2606:4700:4700::1111]/').hostname).toBe('[2606:4700:4700::1111]');
    expect(validateExternalUrl('https://example.com/hook').protocol).toBe('https:');
  });

  it('blocks private/reserved DNS answers but fails open only on resolver network errors', async () => {
    const privateAnswers = [
      '127.0.0.1',
      '10.1.2.3',
      '100.64.0.1',
      '169.254.169.254',
      '172.16.0.1',
      '192.168.1.20',
      '::1',
      'fc00::1',
      'fe80::1',
      'fec0::1',
      '::ffff:127.0.0.1',
    ];
    for (const ip of privateAnswers) {
      await expect(
        validateExternalUrlAsync('https://rebind.example/hook', 'url', { resolver: async () => [ip] }),
        `expected DNS answer blocked: ${ip}`,
      ).rejects.toThrow(SsrfValidationError);
    }

    // Mixed answers block if any answer is private.
    await expect(
      validateExternalUrlAsync('https://dual.example/hook', 'url', {
        resolver: async () => [PUBLIC_IP, '10.0.0.5'],
      }),
    ).rejects.toThrow(SsrfValidationError);

    // Public answers pass.
    const ok = await validateExternalUrlAsync('https://public.example/hook', 'url', {
      resolver: async () => [PUBLIC_IP, '2606:2800:220:1:248:1893:25c8:1946'],
    });
    expect(ok.hostname).toBe('public.example');

    // Resolver network error -> fail open (fetch will fail if DNS is truly down).
    const failedOpen = await validateExternalUrlAsync('https://down.example/hook', 'url', {
      resolver: async () => {
        throw new Error('DoH unreachable');
      },
    });
    expect(failedOpen.hostname).toBe('down.example');

    // Empty answer section (NXDOMAIN-like) -> no private answers, allowed here; fetch will fail.
    const empty = await validateExternalUrlAsync('https://nx.example/hook', 'url', {
      resolver: async () => [],
    });
    expect(empty.hostname).toBe('nx.example');

    // Literal IP hostnames never consult the resolver (sync validation already handled them).
    let resolverCalls = 0;
    const counting: DnsResolver = async () => {
      resolverCalls += 1;
      return [PUBLIC_IP];
    };
    await validateExternalUrlAsync('https://93.184.216.34/hook', 'url', { resolver: counting });
    expect(resolverCalls).toBe(0);
    await expect(
      validateExternalUrlAsync('https://127.0.0.1/hook', 'url', { resolver: counting }),
    ).rejects.toThrow(SsrfValidationError);
    expect(resolverCalls).toBe(0);
  });

  it('default DoH resolver parses A/AAAA answers, blocks private answers, and fails open on network errors', async () => {
    setDnsResolver(null);
    expect(DOH_ENDPOINT).toContain('dns-query');

    // A public IPv4 + empty AAAA -> allowed.
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('type=A&') || url.includes('type=A')) {
        return new Response(
          JSON.stringify({ Status: 0, Answer: [{ name: 'example.com.', type: 1, TTL: 60, data: '93.184.216.34' }] }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ Status: 0 }), { status: 200 });
    });
    const allowed = await validateExternalUrlAsync('https://example.com/hook');
    expect(allowed.hostname).toBe('example.com');
    expect(fetchSpy).toHaveBeenCalled();
    const dohUrls = fetchSpy.mock.calls.map(([u]) => String(u));
    expect(dohUrls.some((u) => u.includes('name=example.com') && u.includes('type=A'))).toBe(true);
    expect(dohUrls.some((u) => u.includes('name=example.com') && u.includes('type=AAAA'))).toBe(true);
    const headers = fetchSpy.mock.calls[0]?.[1] as RequestInit | undefined;
    expect(new Headers(headers?.headers).get('accept')).toBe('application/dns-json');
    expect(headers?.redirect).toBe('manual');

    // Public A + private AAAA -> blocked.
    fetchSpy.mockReset();
    fetchSpy.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('type=A&') || url.endsWith('type=A')) {
        return new Response(
          JSON.stringify({ Answer: [{ type: 1, data: '93.184.216.34' }] }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ Answer: [{ type: 28, data: 'fd00::1' }] }),
        { status: 200 },
      );
    });
    await expect(validateExternalUrlAsync('https://dual.example/hook')).rejects.toThrow(SsrfValidationError);

    // Private A only, AAAA network failure -> still blocked (successful private answer wins).
    fetchSpy.mockReset();
    fetchSpy.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('type=A&') || url.endsWith('type=A')) {
        return new Response(
          JSON.stringify({ Answer: [{ type: 1, data: '10.0.0.9' }] }),
          { status: 200 },
        );
      }
      throw new Error('AAAA lookup failed');
    });
    await expect(validateExternalUrlAsync('https://half.example/hook')).rejects.toThrow(SsrfValidationError);

    // Public A, AAAA resolver failure -> fail CLOSED (partial resolution cannot rule out a private AAAA).
    fetchSpy.mockReset();
    fetchSpy.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('type=A&') || url.endsWith('type=A')) {
        return new Response(
          JSON.stringify({ Answer: [{ type: 1, data: '93.184.216.34' }] }),
          { status: 200 },
        );
      }
      throw new Error('AAAA lookup failed');
    });
    await expect(validateExternalUrlAsync('https://partial.example/hook')).rejects.toThrow(SsrfValidationError);

    // Both DoH queries reject (network error) -> fail open.
    fetchSpy.mockReset();
    fetchSpy.mockRejectedValue(new Error('network down'));
    const failOpen = await validateExternalUrlAsync('https://down.example/hook');
    expect(failOpen.hostname).toBe('down.example');

    // Both DoH queries return HTTP 500 -> fail open.
    fetchSpy.mockReset();
    fetchSpy.mockImplementation(async () => new Response('oops', { status: 500 }));
    await expect(validateExternalUrlAsync('https://down2.example/hook')).resolves.toBeTruthy();

    // Direct resolver call rejects with DnsResolutionError when both lookups fail.
    await expect(defaultDohResolver('down3.example')).rejects.toThrow();
  });

  it('follows redirects manually and validates/DNS-checks every Location target (<=3 hops)', async () => {
    // 1. Redirect to loopback is rejected after the first fetch, without following it.
    let calls: string[] = [];
    let fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      calls.push(String(input));
      return new Response(null, { status: 302, headers: { Location: 'http://127.0.0.1:8080/secret' } });
    });
    await expect(safeFetchWithRedirects('https://public.example/start', { method: 'GET' })).rejects.toThrow(
      SsrfValidationError,
    );
    expect(calls).toEqual(['https://public.example/start']);

    // 2. Redirect to a hostname that resolves to a private address is rejected.
    resetTestDnsResolver();
    setDnsResolver(async (hostname) => (hostname === 'internal.example' ? ['10.0.0.7'] : [PUBLIC_IP]));
    calls = [];
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (input) => {
      calls.push(String(input));
      return new Response(null, { status: 302, headers: { Location: 'https://internal.example/next' } });
    });
    await expect(safeFetchWithRedirects('https://public.example/start', { method: 'GET' })).rejects.toThrow(
      SsrfValidationError,
    );
    expect(calls).toEqual(['https://public.example/start']);

    // 3. Redirect with non-http scheme is rejected.
    usePublicTestDnsResolver();
    calls = [];
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (input) => {
      calls.push(String(input));
      return new Response(null, { status: 302, headers: { Location: 'file:///etc/passwd' } });
    });
    await expect(safeFetchWithRedirects('https://public.example/start', { method: 'GET' })).rejects.toThrow(
      SsrfValidationError,
    );
    expect(calls).toHaveLength(1);

    // 4. Relative redirect to a public target is followed; 302 POST -> GET without body/content-type.
    const requests: Array<{ url: string; method: string; body: unknown; contentType: string | null; redirect: string | undefined }> = [];
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      requests.push({
        url,
        method: String(init?.method ?? 'GET'),
        body: init?.body,
        contentType: new Headers(init?.headers).get('content-type'),
        redirect: init?.redirect,
      });
      if (requests.length === 1) {
        return new Response(null, { status: 302, headers: { Location: '/final?x=1' } });
      }
      return new Response('ok', { status: 200 });
    });
    const res = await safeFetchWithRedirects('https://public.example/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hello: 'world' }),
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('ok');
    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({ url: 'https://public.example/start', method: 'POST', redirect: 'manual' });
    expect(requests[1]).toMatchObject({
      url: 'https://public.example/final?x=1',
      method: 'GET',
      body: undefined,
      contentType: null,
      redirect: 'manual',
    });

    // 5. 307 preserves method/body.
    const preserved: Array<{ method: string; body: unknown }> = [];
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (_input, init) => {
      preserved.push({ method: String(init?.method ?? 'GET'), body: init?.body });
      if (preserved.length === 1) {
        return new Response(null, { status: 307, headers: { Location: 'https://public.example/final' } });
      }
      return new Response('ok', { status: 200 });
    });
    await safeFetchWithRedirects('https://public.example/start', {
      method: 'POST',
      body: JSON.stringify({ keep: true }),
    });
    expect(preserved).toEqual([
      { method: 'POST', body: JSON.stringify({ keep: true }) },
      { method: 'POST', body: JSON.stringify({ keep: true }) },
    ]);

    // 5b. 301/302 must not rewrite PUT to GET or drop its body.
    const putCalls: Array<{ method: string; body: unknown }> = [];
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (_input, init) => {
      putCalls.push({ method: String(init?.method ?? 'GET'), body: init?.body });
      if (putCalls.length === 1) {
        return new Response(null, { status: 301, headers: { Location: '/moved' } });
      }
      return new Response('ok', { status: 200 });
    });
    await safeFetchWithRedirects('https://public.example/start', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keep: 'put-body' }),
    });
    expect(putCalls).toEqual([
      { method: 'PUT', body: JSON.stringify({ keep: 'put-body' }) },
      { method: 'PUT', body: JSON.stringify({ keep: 'put-body' }) },
    ]);

    // 5c. Cross-origin redirects never forward credentials or custom headers (body/method kept on 307).
    const crossReqs: Array<{ url: string; authorization: string | null; apiKey: string | null; contentType: string | null; body: unknown }> = [];
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (input, init) => {
      const headers = new Headers(init?.headers);
      crossReqs.push({
        url: String(input),
        authorization: headers.get('authorization'),
        apiKey: headers.get('x-api-key'),
        contentType: headers.get('content-type'),
        body: init?.body,
      });
      if (crossReqs.length === 1) {
        return new Response(null, { status: 307, headers: { Location: 'https://other.example/final' } });
      }
      return new Response('ok', { status: 200 });
    });
    await safeFetchWithRedirects('https://public.example/start', {
      method: 'PUT',
      headers: {
        Authorization: 'Bearer super-secret-token',
        'X-Api-Key': 'custom-secret-key',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ a: 1 }),
    });
    expect(crossReqs).toHaveLength(2);
    expect(crossReqs[1]).toMatchObject({
      url: 'https://other.example/final',
      authorization: null,
      apiKey: null,
      contentType: 'application/json',
      body: JSON.stringify({ a: 1 }),
    });

    // 6. 303 always converts to GET.
    const methods: string[] = [];
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (_input, init) => {
      methods.push(String(init?.method ?? 'GET'));
      if (methods.length === 1) {
        return new Response(null, { status: 303, headers: { Location: 'https://public.example/final' } });
      }
      return new Response('ok', { status: 200 });
    });
    await safeFetchWithRedirects('https://public.example/start', { method: 'PUT', body: 'x' });
    expect(methods).toEqual(['PUT', 'GET']);

    // 7. 4 hops exceeds the default max of 3.
    calls = [];
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      calls.push(url);
      const hop = Number(url.split('/r')[1] ?? '0');
      return new Response(null, {
        status: 302,
        headers: { Location: `/r${hop + 1}` },
      });
    });
    await expect(safeFetchWithRedirects('https://public.example/r0', { method: 'GET' })).rejects.toThrow(
      /maximum of 3 redirects/,
    );
    expect(calls).toEqual([
      'https://public.example/r0',
      'https://public.example/r1',
      'https://public.example/r2',
      'https://public.example/r3',
    ]);

    // 8. 302 with no Location is returned as-is so the adapter reports an HTTP failure.
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => new Response('moved', { status: 302 }));
    const noLoc = await safeFetchWithRedirects('https://public.example/start', { method: 'GET' });
    expect(noLoc.status).toBe(302);
  });

  it('caps response body reads (~16KB) via streaming for excerpts', async () => {
    let pulls = 0;
    const chunks: Uint8Array[] = [];
    chunks.push(new TextEncoder().encode('HEAD SECRET_TOKEN ' + 'a'.repeat(8192 - 18)));
    for (let i = 1; i < 10; i++) {
      chunks.push(new TextEncoder().encode('x'.repeat(4096) + `CHUNK${i}`));
    }
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulls >= chunks.length) {
          controller.close();
          return;
        }
        controller.enqueue(chunks[pulls]);
        pulls += 1;
      },
    });
    const res = new Response(stream as unknown as BodyInit, { status: 200 });
    const excerpt = await readResponseExcerpt(res, ['SECRET_TOKEN']);
    expect(excerpt).not.toContain('SECRET_TOKEN');
    expect(excerpt).toContain('[REDACTED]');
    expect(excerpt).not.toContain('CHUNK1');
    expect(excerpt).not.toContain('CHUNK9');
    expect(excerpt.length).toBeLessThanOrEqual(240);
    // 16KB cap over 4096-byte chunks after the first 8192-byte chunk => at most 3 chunks pulled.
    expect(pulls).toBeLessThanOrEqual(4);

    // A marker that only starts after 16KB is not captured.
    let pulls2 = 0;
    const bigChunks: Uint8Array[] = [];
    for (let i = 0; i < 8; i++) {
      bigChunks.push(new TextEncoder().encode('z'.repeat(4095) + (i === 7 ? 'LATE' : 'y')));
    }
    const stream2 = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulls2 >= bigChunks.length) {
          controller.close();
          return;
        }
        controller.enqueue(bigChunks[pulls2]);
        pulls2 += 1;
      },
    });
    const res2 = new Response(stream2 as unknown as BodyInit, { status: 200 });
    const excerpt2 = await readResponseExcerpt(res2, []);
    expect(excerpt2).not.toContain('LATE');
    expect(pulls2).toBeLessThan(bigChunks.length);

    // Empty/no body responses yield an empty excerpt.
    expect(await readResponseExcerpt(new Response(null, { status: 204 }), [])).toBe('');
    expect(truncateExcerpt('hello   world')).toBe('hello world');
  });

  it('redacts short explicit secrets and URL query values', async () => {
    expect(redactSecrets('boom abc end', ['abc'])).toBe('boom [REDACTED] end');
    expect(redactSecrets('key=xy!', ['xy'])).toBe('key=[REDACTED]!');
    expect(redactSecrets('quoted "abc" value', ['abc'])).toContain('[REDACTED]');

    // URL query values are scrubbed even when not explicitly listed as a secret.
    const echoedUrl = 'GET https://api.example/hook?token=abc123&mode=fast failed';
    const redactedUrl = redactSecrets(echoedUrl, []);
    expect(redactedUrl).not.toContain('abc123');
    expect(redactedUrl).not.toContain('fast');
    expect(redactedUrl).toContain('token=[REDACTED]');
    expect(redactedUrl).toContain('mode=[REDACTED]');

    // A URL passed as an explicit secret also redacts its query values.
    const fullUrl = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=SHORTKEY&debug=1';
    const redactedFull = redactSecrets(`failed calling ${fullUrl}`, [fullUrl]);
    expect(redactedFull).not.toContain('SHORTKEY');
    expect(redactedFull).not.toContain('debug=1');
    expect(redactedFull).toContain('[REDACTED]');

    // collectConfigSecrets includes query parameter values from URL-bearing config fields.
    const secrets = collectConfigSecrets('wecom', { webhookUrl: fullUrl });
    expect(secrets).toContain(fullUrl);
    expect(secrets).toContain('SHORTKEY');
    expect(secrets).toContain('1');
  });

  it('webhook adapter redacts query values and short header secrets echoed by the remote end', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('failed for token=QUERY_SECRET and hdr abc', { status: 400 }));

    const result = await dispatchToChannel(
      {
        id: 'webhook',
        enabled: true,
        updatedAt: null,
        config: {
          url: 'https://public.example/hook?token=QUERY_SECRET',
          method: 'POST',
          headersJson: '{"X-Auth":"abc"}',
        },
      },
      { title: 'T', body: 'B' },
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('failed');
    expect(result.responseExcerpt).not.toContain('QUERY_SECRET');
    expect(result.responseExcerpt).not.toContain('abc');
    expect(result.responseExcerpt).toContain('[REDACTED]');
    expect(result.error).toBe('Webhook HTTP 400');
  });

  it('webhook redacts URL path segments and bare header tokens echoed by upstream', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response('401 path SECRETPATHTOKEN ids T111 B222 auth HEADERSECRET999', { status: 401 }),
      );
    const result = await dispatchToChannel(
      {
        id: 'webhook',
        enabled: true,
        updatedAt: null,
        config: {
          url: 'https://hooks.example/services/T111/B222/SECRETPATHTOKEN',
          method: 'POST',
          headersJson: '{"Authorization":"Bearer HEADERSECRET999"}',
        },
      },
      { title: 'T', body: 'B' },
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('failed');
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('SECRETPATHTOKEN');
    expect(serialized).not.toContain('HEADERSECRET999');
    expect(serialized).not.toContain('T111');
    expect(result.error).toBe('Webhook HTTP 401');
    expect(result.responseExcerpt).toContain('[REDACTED]');
  });

  it('webhook template rendering is single-pass and does not re-interpret $& or {{body}} in content', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok', { status: 200 }));
    const title = 'Price $& {{body}}';
    const body = 'Hello $1 {{title}}';
    const result = await webhookAdapter.send(
      {
        url: 'https://public.example/hook',
        method: 'POST',
        template: 'T={{title}}|B={{body}}|M={{message}}',
      },
      { title, body },
    );
    expect(result.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const sentBody = String((fetchMock.mock.calls[0]?.[1] as RequestInit).body);
    expect(sentBody).toBe(`T=${title}|B=${body}|M=${title}\n${body}`);
    expect(sentBody).toContain('Price $& {{body}}');
    expect(sentBody).not.toContain('T=Price [REDACTED]');
  });

  it('channel PUT and restore reject hostnames that resolve to private answers; dispatch re-checks DNS at send time', async () => {
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env);
    setDnsResolver(async (hostname) => {
      if (hostname === 'private-dns.example') return ['10.0.0.5'];
      return [PUBLIC_IP];
    });

    const blockedSave = await jsonRequest<{ code?: string }>(env, '/api/channels/webhook', {
      method: 'PUT',
      cookie,
      body: { enabled: true, config: { url: 'https://private-dns.example/hook', method: 'POST' } },
    });
    expect(blockedSave.status).toBe(400);
    expect(blockedSave.body.code).toBe('SSRF_BLOCKED');

    const saved = await jsonRequest(env, '/api/channels/webhook', {
      method: 'PUT',
      cookie,
      body: { enabled: true, config: { url: 'https://public.example/hook', method: 'POST' } },
    });
    expect(saved.status).toBe(200);

    // DNS answer changes after saving (rebinding): send-time check must block and never fetch.
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    setDnsResolver(async (hostname) => {
      if (hostname === 'public.example') return ['10.0.0.6'];
      if (hostname === 'private-dns.example') return ['10.0.0.5'];
      return [PUBLIC_IP];
    });
    const testRes = await jsonRequest<{ ok: boolean; error?: string }>(env, '/api/channels/webhook/test', {
      method: 'POST',
      cookie,
    });
    expect(testRes.status).toBe(200);
    expect(testRes.body.ok).toBe(false);
    expect(testRes.body.error ?? '').toContain('blocked');
    expect(fetchMock).not.toHaveBeenCalled();

    // Restore also performs DNS validation for channel URLs.
    const restoreRes = await jsonRequest<{ code?: string }>(env, '/api/restore', {
      method: 'POST',
      cookie,
      body: {
        mode: 'merge',
        backup: {
          version: 4,
          exportedAt: '2026-05-10T00:00:00.000Z',
          settings: { timezone: 'UTC', digestHour: 9, defaultCurrency: 'USD' },
          subscriptions: [],
          payments: [],
          channels: [
            {
              id: 'webhook',
              enabled: true,
              config: { url: 'https://private-dns.example/hook', method: 'POST' },
              updatedAt: '2026-05-10T00:00:00.000Z',
            },
          ],
        },
      },
    });
    expect(restoreRes.status).toBe(400);
    expect(restoreRes.body.code).toBe('SSRF_BLOCKED');
  });
});
