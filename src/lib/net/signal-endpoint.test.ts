import { describe, it, expect, vi, beforeEach } from 'vitest';

// In-memory stand-in for Netlify Blobs (hoisted so the mock factory can use it).
const { mem } = vi.hoisted(() => ({ mem: new Map<string, string>() }));
vi.mock('@netlify/blobs', () => ({
	getStore: () => ({
		async setJSON(k: string, v: unknown, opts?: { onlyIfNew?: boolean }) {
			// `onlyIfNew` is how room codes are claimed without a race — the mock
			// has to report the write being refused, not just swallow it.
			if (opts?.onlyIfNew && mem.has(k)) return { modified: false };
			mem.set(k, JSON.stringify(v));
			return { modified: true };
		},
		async get(k: string) {
			const v = mem.get(k);
			return v ? JSON.parse(v) : null;
		},
		async delete(k: string) {
			mem.delete(k);
		}
	})
}));

import { DELETE, GET, POST, PUT } from '../../routes/api/signal/+server';
import { MAX_SDP_CHARS } from './room-store.server';

// Minimal RequestEvent shim — the handlers only touch `request` and `url`.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ev = (opts: { code?: string; body?: unknown }): any => ({
	url: new URL(`http://x/api/signal${opts.code ? `?code=${opts.code}` : ''}`),
	request: new Request('http://x/api/signal', {
		method: 'POST',
		body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
	})
});

describe('signal endpoint', () => {
	beforeEach(() => mem.clear());

	it('runs the full handshake: create → fetch offer → answer → fetch answer', async () => {
		const created = await (await POST(ev({ body: { offer: 'OFF' } }))).json();
		expect(created.code).toMatch(/^\d{4}$/);
		expect(created.expiresAt).toBeGreaterThan(Date.now());

		const code = created.code;
		const offerRes = await (await GET(ev({ code }))).json();
		expect(offerRes.offer).toBe('OFF');
		expect(offerRes.answer).toBeNull();

		expect((await PUT(ev({ code, body: { answer: 'ANS' } }))).status).toBe(200);

		const answerRes = await (await GET(ev({ code }))).json();
		expect(answerRes.answer).toBe('ANS');
	});

	it('404s an unknown room code', async () => {
		expect((await GET(ev({ code: '0000' }))).status).toBe(404);
	});

	it('never hands the same code to two hosts at once', async () => {
		// Force every candidate onto one code, so the second POST has to be the
		// one that discovers the collision through the conditional write.
		const fixed = vi.spyOn(Math, 'random').mockReturnValue(0);
		try {
			const first = await (await POST(ev({ body: { offer: 'A' } }))).json();
			expect(first.code).toBe('1000');
			await expect(POST(ev({ body: { offer: 'B' } }))).rejects.toThrow(/no free room code/);
			// The first host's offer survived intact.
			expect((await (await GET(ev({ code: '1000' }))).json()).offer).toBe('A');
		} finally {
			fixed.mockRestore();
		}
	});

	it('rejects bad input', async () => {
		expect((await POST(ev({ body: {} }))).status).toBe(400); // no offer
		expect((await GET(ev({}))).status).toBe(400); // no code
	});

	it('refuses a blob far larger than any SDP', async () => {
		const huge = 'x'.repeat(MAX_SDP_CHARS + 1);
		expect((await POST(ev({ body: { offer: huge } }))).status).toBe(413);

		const { code } = await (await POST(ev({ body: { offer: 'OFF' } }))).json();
		expect((await PUT(ev({ code, body: { answer: huge } }))).status).toBe(413);
	});

	it('re-offers into the same room: new offer, no stale answer, next rev', async () => {
		const created = await (await POST(ev({ body: { offer: 'OFF1' } }))).json();
		const code = created.code;
		expect(created.rev).toBe(1);
		await PUT(ev({ code, body: { answer: 'ANS1' } }));

		// The host's connection broke; it publishes a fresh offer in the room
		// it already has. The answer to the old offer is no use against it.
		const again = await (await POST(ev({ code, body: { offer: 'OFF2' } }))).json();
		expect(again.code).toBe(code);
		expect(again.rev).toBe(2);
		expect(again.createdAt).toBe(created.createdAt); // the same room, not a new one

		const room = await (await GET(ev({ code }))).json();
		expect(room.offer).toBe('OFF2');
		expect(room.answer).toBeNull();
		expect(room.rev).toBe(2);
	});

	it('gives the room more time whenever the host re-offers into it', async () => {
		// A match can easily outlive the ten minutes a fresh table gets. Each
		// re-offer is a host saying it is still waiting there, so the room's
		// expiry moves with it — while `createdAt`, which is what tells this
		// room from a later one on the same code, stays put.
		const t0 = Date.now();
		vi.setSystemTime(t0);
		const created = await (await POST(ev({ body: { offer: 'OFF1' } }))).json();
		const code = created.code;

		vi.setSystemTime(t0 + 9 * 60_000); // nine minutes later, nearly out
		const again = await (await POST(ev({ code, body: { offer: 'OFF2' } }))).json();
		expect(again.createdAt).toBe(created.createdAt);
		expect(again.expiresAt).toBeGreaterThan(created.expiresAt);

		// Past the original expiry, the room is still there to be joined.
		vi.setSystemTime(t0 + 11 * 60_000);
		const room = await (await GET(ev({ code }))).json();
		expect(room.offer).toBe('OFF2');
		expect(room.expiresAt).toBe(again.expiresAt);

		// But it is not immortal: ten minutes after the last re-offer it goes.
		vi.setSystemTime(t0 + 9 * 60_000 + 10 * 60_000 + 1);
		expect((await GET(ev({ code }))).status).toBe(404);
		vi.useRealTimers();
	});

	it('404s a re-offer to a room that has gone', async () => {
		expect((await POST(ev({ code: '0000', body: { offer: 'OFF' } }))).status).toBe(404);
	});

	it('lets the host give the room up early', async () => {
		const { code } = await (await POST(ev({ body: { offer: 'OFF' } }))).json();
		expect((await DELETE(ev({ code }))).status).toBe(200);
		expect((await GET(ev({ code }))).status).toBe(404);
	});
});
