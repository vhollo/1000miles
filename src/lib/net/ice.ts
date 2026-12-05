/**
 * The ICE configuration: where to get it, and how long one copy is good for.
 *
 * `/api/ice` costs a function call and, when TURN credentials are configured,
 * a call on to the TURN provider. The configuration does not change between
 * two attempts a minute apart, so it is fetched once and kept — and fetched
 * ahead of time, while the player is still reading the screen, so that tapping
 * "Open a table" does not start with a round trip.
 *
 * No Svelte and no `$app/*` here, so the caching rules can be tested directly.
 */

/** How long one fetched configuration is reused. Credentials outlive this. */
export const ICE_TTL_MS = 600_000;
/** A captive portal answers slowly rather than failing, so cap the wait. */
export const ICE_TIMEOUT_MS = 2500;
/** Enough to find a candidate when the real configuration can't be had. */
export const FALLBACK_ICE: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];

let cached: { servers: RTCIceServer[]; at: number } | null = null;
let inFlight: Promise<RTCIceServer[]> | null = null;

/**
 * Direct pairing has to work with no internet at all. Offline, STUN and TURN
 * are unreachable anyway and only make ICE gathering sit and wait, so there is
 * nothing worth asking for: the LAN host candidates are all two devices on one
 * network need.
 */
function offline(): boolean {
	return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/** Is there a usable configuration in hand right now? */
export function iceCached(now = Date.now()): boolean {
	return !!cached && now - cached.at < ICE_TTL_MS;
}

/** Forget the cached configuration. */
export function clearIceCache(): void {
	cached = null;
	inFlight = null;
}

/**
 * The ICE servers to build a connection with.
 *
 * Only a real answer is cached: a fallback means the request failed, and the
 * next attempt should try again rather than inherit the failure. Concurrent
 * callers share one request — both peers of a rebuild ask at the same moment.
 */
export async function iceServers(now = Date.now()): Promise<RTCIceServer[]> {
	if (offline()) return [];
	if (cached && now - cached.at < ICE_TTL_MS) return cached.servers;
	if (inFlight) return inFlight;

	inFlight = (async () => {
		try {
			const res = await fetch('/api/ice', { signal: AbortSignal.timeout(ICE_TIMEOUT_MS) });
			if (res.ok) {
				const { iceServers: servers } = (await res.json()) as { iceServers: RTCIceServer[] };
				if (Array.isArray(servers) && servers.length > 0) {
					cached = { servers, at: Date.now() };
					return servers;
				}
			}
		} catch {
			/* offline, captive portal, or the endpoint is down */
		}
		return FALLBACK_ICE;
	})();

	try {
		return await inFlight;
	} finally {
		inFlight = null;
	}
}

/** Warm the cache while the player is still looking at the screen. */
export function prefetchIceServers(): void {
	void iceServers().catch(() => {});
}

/**
 * Is there a relay in this configuration? Retrying a failed handshake over
 * TURN alone is only worth doing when there is a TURN server to use; without
 * one it would rule out every candidate and fail faster.
 */
export function hasRelay(servers: RTCIceServer[]): boolean {
	return servers.some((s) => {
		const urls = typeof s.urls === 'string' ? [s.urls] : (s.urls ?? []);
		return urls.some((u) => u.startsWith('turn:') || u.startsWith('turns:'));
	});
}
