import { setDnsResolver } from '../../src/worker/notify/ssrf';

export const PUBLIC_TEST_IPV4 = '93.184.216.34';
export const PUBLIC_TEST_IPV6 = '2606:2800:220:1:248:1893:25c8:1946';

/**
 * Injects a deterministic, public-IP DNS resolver so tests that mock global fetch (for channel
 * deliveries and rate lookups) do not consume their mocked responses with real DoH requests.
 */
export function usePublicTestDnsResolver(): void {
  setDnsResolver(async () => [PUBLIC_TEST_IPV4, PUBLIC_TEST_IPV6]);
}

export function resetTestDnsResolver(): void {
  setDnsResolver(null);
}
