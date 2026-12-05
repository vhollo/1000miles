import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
	FALLBACK_ICE,
	ICE_TTL_MS,
	clearIceCache,
	hasRelay,
	iceCached,
	iceServers
} from './ice';

const TURN: RTCIceServer[] = [
	{ urls: 'stun:stun.example:3478' },
	{ urls: 'turn:relay.example:443', username: 'u', credential: 'c' }
];

/** A `fetch` that answers `/api/ice` and counts how often it was asked. */
function fakeFetch(body: unknown, ok = true) {
	return vi.fn(async () => ({ ok, json: async () => body }) as unknown as Response);
}

describe('ice configuration', () => {
	beforeEach(() => clearIceCache());
	afterEach(() => vi.unstubAllGlobals());

	it('fetches once and reuses the answer', async () => {
		const f = fakeFetch({ iceServers: TURN });
		vi.stubGlobal('fetch', f);

		expect(await iceServers()).toEqual(TURN);
		expect(await iceServers()).toEqual(TURN);
		expect(f).toHaveBeenCalledTimes(1);
		expect(iceCached()).toBe(true);
	});

	it('asks again once the copy is old', async () => {
		const f = fakeFetch({ iceServers: TURN });
		vi.stubGlobal('fetch', f);

		const t0 = Date.now();
		await iceServers(t0);
		expect(iceCached(t0 + ICE_TTL_MS + 1)).toBe(false);
		await iceServers(t0 + ICE_TTL_MS + 1);
		expect(f).toHaveBeenCalledTimes(2);
	});

	it('shares one request between callers asking at the same moment', async () => {
		const f = fakeFetch({ iceServers: TURN });
		vi.stubGlobal('fetch', f);

		const [a, b] = await Promise.all([iceServers(), iceServers()]);
		expect(a).toEqual(TURN);
		expect(b).toEqual(TURN);
		expect(f).toHaveBeenCalledTimes(1);
	});

	it('falls back without caching, so the next attempt tries again', async () => {
		const failing = vi.fn(async () => {
			throw new Error('offline');
		});
		vi.stubGlobal('fetch', failing);

		expect(await iceServers()).toEqual(FALLBACK_ICE);
		expect(iceCached()).toBe(false);

		const f = fakeFetch({ iceServers: TURN });
		vi.stubGlobal('fetch', f);
		expect(await iceServers()).toEqual(TURN);
	});

	it('asks for nothing at all when the device is offline', async () => {
		const f = fakeFetch({ iceServers: TURN });
		vi.stubGlobal('fetch', f);
		vi.stubGlobal('navigator', { onLine: false });

		// Direct pairing on a LAN: host candidates are all that is wanted.
		expect(await iceServers()).toEqual([]);
		expect(f).not.toHaveBeenCalled();
	});

	it('knows whether a configuration can relay', () => {
		expect(hasRelay(TURN)).toBe(true);
		expect(hasRelay(FALLBACK_ICE)).toBe(false);
		expect(hasRelay([])).toBe(false);
		expect(hasRelay([{ urls: ['stun:a:1', 'turns:b:443'] }])).toBe(true);
	});
});
