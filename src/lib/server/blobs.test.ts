import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * The dev stand-in for Netlify Blobs, and — more to the point — the gate in
 * front of it. Getting this wrong in the safe direction costs a 500 on a dev
 * server; getting it wrong the other way puts an in-memory store on Netlify,
 * where every request may be a different instance and a paired game would
 * lose its room between the offer and the answer.
 *
 * Both consumers are exercised through their own modules rather than through
 * `blobStore` alone, because what matters is that a real operation completes.
 */

class MissingBlobsEnvironmentError extends Error {
	constructor() {
		super('The environment has not been configured to use Netlify Blobs');
		this.name = 'MissingBlobsEnvironmentError';
	}
}

vi.mock('@netlify/blobs', () => ({
	getStore: () => {
		throw new MissingBlobsEnvironmentError();
	}
}));

const env = globalThis as { process?: { env?: Record<string, string | undefined> } };
let original: string | undefined;

/** Load a fresh copy of the modules, so the one-time stand-ins are rebuilt. */
async function fresh(nodeEnv: string | undefined) {
	if (env.process?.env) {
		if (nodeEnv === undefined) delete env.process.env.NODE_ENV;
		else env.process.env.NODE_ENV = nodeEnv;
	}
	vi.resetModules();
	return {
		blobs: await import('$lib/server/blobs'),
		rooms: await import('$lib/net/room-store.server'),
		push: await import('$lib/push/store')
	};
}

const subscription = (endpoint = 'https://push.example.com/abc') => ({
	endpoint,
	keys: { p256dh: 'p', auth: 'a' }
});

describe('Netlify Blobs without a Blobs environment', () => {
	beforeEach(() => {
		original = env.process?.env?.NODE_ENV;
		vi.spyOn(console, 'warn').mockImplementation(() => {});
	});
	afterEach(() => {
		if (env.process?.env) {
			if (original === undefined) delete env.process.env.NODE_ENV;
			else env.process.env.NODE_ENV = original;
		}
		vi.restoreAllMocks();
	});

	it('serves the whole room-code handshake on a dev server', async () => {
		const { rooms } = await fresh('development');
		const room = await rooms.allocRoom('OFFER');
		expect(room.code).toMatch(/^\d{4}$/);

		const live = await rooms.getRoom(room.code);
		expect(live?.offer).toBe('OFFER');
		expect(live?.answer).toBeNull();
		expect(live?.rev).toBe(1);

		await rooms.saveRoom(room.code, { ...live!, answer: 'ANSWER' });
		expect((await rooms.getRoom(room.code))?.answer).toBe('ANSWER');

		// A re-offer raises the generation and clears the stale answer.
		const again = await rooms.reofferRoom(room.code, 'OFFER2');
		expect(again?.rev).toBe(2);
		expect(again?.answer).toBeNull();

		await rooms.deleteRoom(room.code);
		expect(await rooms.getRoom(room.code)).toBeNull();
	});

	it('keeps two rooms apart rather than sharing one bucket', async () => {
		const { rooms } = await fresh('development');
		const a = await rooms.allocRoom('OFFER-A');
		const b = await rooms.allocRoom('OFFER-B');
		expect(a.code).not.toBe(b.code);
		expect((await rooms.getRoom(a.code))?.offer).toBe('OFFER-A');
		expect((await rooms.getRoom(b.code))?.offer).toBe('OFFER-B');
	});

	it('serves a device and its tokens on a dev server', async () => {
		const { push } = await fresh('development');
		const did = push.mintSecret();
		const sub = subscription();
		const hash = await push.hashKey(push.mintSecret());

		await push.putDevice(did, {
			sub,
			createdAt: 1,
			lastSeenAt: 1,
			tokens: [hash],
			rx: { day: '2026-01-01', n: 0 }
		});
		await push.indexEndpoint(sub.endpoint, did);
		await push.putToken(hash, {
			did,
			label: 'Jo',
			createdAt: 1,
			tx: { day: '2026-01-01', n: 0 }
		});

		expect((await push.getDevice(did))?.sub.endpoint).toBe(sub.endpoint);
		expect(await push.findDeviceByEndpoint(sub.endpoint)).toBe(did);
		expect((await push.getToken(hash))?.label).toBe('Jo');

		// Deleting the device cascades to its endpoint index and its tokens.
		await push.deleteDevice(did);
		expect(await push.getDevice(did)).toBeNull();
		expect(await push.findDeviceByEndpoint(sub.endpoint)).toBeNull();
		expect(await push.getToken(hash)).toBeNull();
	});

	it('gives each store name its own records', async () => {
		const { blobs } = await fresh('development');
		await blobs.blobStore('one').setJSON('shared-key', { from: 'one' });
		await blobs.blobStore('two').setJSON('shared-key', { from: 'two' });
		expect(await blobs.blobStore('one').get('shared-key', { type: 'json' })).toEqual({
			from: 'one'
		});
		expect(await blobs.blobStore('two').get('shared-key', { type: 'json' })).toEqual({
			from: 'two'
		});
	});

	it('refuses the write that would claim a code twice', async () => {
		const { blobs } = await fresh('development');
		const s = blobs.blobStore('one');
		expect((await s.setJSON('1234', { offer: 'A' }, { onlyIfNew: true })).modified).toBe(true);
		expect((await s.setJSON('1234', { offer: 'B' }, { onlyIfNew: true })).modified).toBe(false);
		expect(await s.get('1234', { type: 'json' })).toEqual({ offer: 'A' });
	});

	it('refuses to stand in when NODE_ENV says production', async () => {
		const { blobs, rooms, push } = await fresh('production');
		expect(() => blobs.blobStore('one')).toThrow(/Netlify Blobs/);
		await expect(rooms.allocRoom('OFFER')).rejects.toThrow(/Netlify Blobs/);
		await expect(push.getDevice('d')).rejects.toThrow(/Netlify Blobs/);
	});

	it('refuses to stand in when NODE_ENV says nothing at all', async () => {
		const { blobs, rooms, push } = await fresh(undefined);
		expect(() => blobs.blobStore('one')).toThrow(/Netlify Blobs/);
		await expect(rooms.allocRoom('OFFER')).rejects.toThrow(/Netlify Blobs/);
		await expect(push.getDevice('d')).rejects.toThrow(/Netlify Blobs/);
	});

	it('says so once per store, not once per operation', async () => {
		const { blobs } = await fresh('development');
		const warn = vi.mocked(console.warn);
		warn.mockClear();
		blobs.blobStore('one');
		blobs.blobStore('one');
		blobs.blobStore('two');
		expect(warn).toHaveBeenCalledTimes(2);
		expect(warn.mock.calls[0][0]).toContain('[one]');
		expect(warn.mock.calls[1][0]).toContain('[two]');
	});
});
