import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
	EAGER_UNTIL_MS,
	POLL_EAGER_MS,
	POLL_HIDDEN_MS,
	POLL_PATIENT_MS,
	POLL_STEADY_MS,
	STEADY_UNTIL_MS,
	answerPollDelay,
	closeRoom,
	createRoom,
	fetchAnswer,
	fetchOffer,
	postAnswer,
	reoffer,
	SignalError
} from './signal';

const BASE = '/api/signal';
const ok = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('signal client', () => {
	beforeEach(() => vi.restoreAllMocks());

	it('createRoom POSTs the offer and returns the code', async () => {
		const f = vi.fn().mockResolvedValue(ok({ code: '4821' }));
		vi.stubGlobal('fetch', f);
		const room = await createRoom('OFFER');
		expect(room.code).toBe('4821');
		// An older server doesn't send `expiresAt`; fall back rather than expire
		// the room instantly.
		expect(room.expiresAt).toBeGreaterThan(Date.now());
		expect(f.mock.calls[0][0]).toBe(BASE);
		expect(f.mock.calls[0][1].method).toBe('POST');
		expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ offer: 'OFFER' });
	});

	it('fetchOffer returns the offer, throws on 404', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ok({ offer: 'O', answer: null })));
		expect(await fetchOffer('4821')).toBe('O');

		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ok({}, 404)));
		await expect(fetchOffer('0000')).rejects.toThrow(/not found/i);
	});

	it('fetchAnswer is null until the guest answers, then returns it', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ok({ offer: 'O', answer: null })));
		expect(await fetchAnswer('4821')).toBeNull();

		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ok({ offer: 'O', answer: 'A' })));
		expect(await fetchAnswer('4821')).toBe('A');
	});

	it('reoffer POSTs to the existing room and reports the new generation', async () => {
		const f = vi.fn().mockResolvedValue(ok({ code: '4821', rev: 2, createdAt: 1000 }));
		vi.stubGlobal('fetch', f);
		const room = await reoffer('4821', 'OFFER2');
		expect(room.rev).toBe(2);
		expect(room.createdAt).toBe(1000);
		expect(f.mock.calls[0][0]).toBe(`${BASE}?code=4821`);
		expect(f.mock.calls[0][1].method).toBe('POST');
	});

	it('closeRoom DELETEs, and shrugs off a failure', async () => {
		const f = vi.fn().mockResolvedValue(ok({ ok: true }));
		vi.stubGlobal('fetch', f);
		await closeRoom('4821');
		expect(f.mock.calls[0][1].method).toBe('DELETE');

		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
		await expect(closeRoom('4821')).resolves.toBeUndefined();
	});

	it('postAnswer PUTs to the room', async () => {
		const f = vi.fn().mockResolvedValue(ok({ ok: true }));
		vi.stubGlobal('fetch', f);
		await postAnswer('4821', 'ANS');
		expect(f.mock.calls[0][0]).toBe(`${BASE}?code=4821`);
		expect(f.mock.calls[0][1].method).toBe('PUT');
		expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ answer: 'ANS' });
	});
});

describe('how a failed call reports itself', () => {
	beforeEach(() => vi.restoreAllMocks());

	// The point of the whole type: "are you online?" is the wrong question
	// when the server answered and failed, and the UI needs to tell them apart.
	it('carries the status when the server answers with a failure', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ok({}, 500)));
		const err = await createRoom('OFFER').catch((e: unknown) => e);
		expect(err).toBeInstanceOf(SignalError);
		expect((err as SignalError).status).toBe(500);
		expect((err as SignalError).serverFault).toBe(true);
		expect((err as SignalError).unreachable).toBe(false);
	});

	it('reports status 0 when the request never got an answer', async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
		const err = await createRoom('OFFER').catch((e: unknown) => e);
		expect(err).toBeInstanceOf(SignalError);
		expect((err as SignalError).unreachable).toBe(true);
		expect((err as SignalError).serverFault).toBe(false);
	});

	it('does not call a bad room code a server fault', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ok({}, 404)));
		const err = await fetchOffer('0000').catch((e: unknown) => e);
		expect((err as Error).message).toBe('Room not found');
	});

	it('types a failed answer the same way', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ok({}, 503)));
		const err = await postAnswer('4821', 'ANSWER').catch((e: unknown) => e);
		expect(err).toBeInstanceOf(SignalError);
		expect((err as SignalError).serverFault).toBe(true);
	});
});

describe('answer poll cadence', () => {
	it('is brisk while someone is likely watching, then eases off', () => {
		expect(answerPollDelay(0)).toBe(POLL_EAGER_MS);
		expect(answerPollDelay(EAGER_UNTIL_MS - 1)).toBe(POLL_EAGER_MS);
		expect(answerPollDelay(EAGER_UNTIL_MS)).toBe(POLL_STEADY_MS);
		expect(answerPollDelay(STEADY_UNTIL_MS - 1)).toBe(POLL_STEADY_MS);
		expect(answerPollDelay(STEADY_UNTIL_MS)).toBe(POLL_PATIENT_MS);
		expect(answerPollDelay(9_999_999)).toBe(POLL_PATIENT_MS);
	});

	it('backs right off while the tab is hidden, however long the wait', () => {
		expect(answerPollDelay(0, true)).toBe(POLL_HIDDEN_MS);
		expect(answerPollDelay(STEADY_UNTIL_MS + 1, true)).toBe(POLL_HIDDEN_MS);
	});

	it('costs fewer reads over three minutes than a flat 1.5s cadence did', () => {
		let reads = 0;
		for (let t = 0; t < 180_000; t += answerPollDelay(t)) reads++;
		expect(reads).toBeLessThan(180_000 / 1500);
		// …while still reading at least once a second in the first few seconds,
		// which is where nearly every join actually happens.
		expect(answerPollDelay(2000)).toBeLessThanOrEqual(1000);
	});
});
