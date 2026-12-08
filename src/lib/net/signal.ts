/**
 * Client for the Netlify signaling function. Trades the long SDP blobs through
 * a tiny 4-digit room code instead of copy/paste.
 */

const BASE = '/api/signal';

/**
 * A call to the room broker that did not succeed.
 *
 * `status` is what the server answered with, or 0 when nothing answered at
 * all. Callers need that difference to say something true to the player: a
 * 5xx means the server is reachable and broken, which checking your own
 * connection will never fix.
 */
export class SignalError extends Error {
	readonly status: number;
	constructor(message: string, status: number) {
		super(message);
		this.name = 'SignalError';
		this.status = status;
	}
	/** Nothing answered — no network, or the server is unreachable. */
	get unreachable(): boolean {
		return this.status === 0;
	}
	/** The server answered, and failed. The player's connection is not the problem. */
	get serverFault(): boolean {
		return this.status >= 500;
	}
}

/**
 * `fetch`, with a request that never got an answer turned into a `SignalError`
 * of its own. Status handling stays with the caller, because 404 means
 * "no such room" on one route and a plain failure on the others.
 */
async function send(url: string, init: RequestInit | undefined, failure: string): Promise<Response> {
	try {
		return await fetch(url, init);
	} catch {
		throw new SignalError(failure, 0);
	}
}

/**
 * How long a room stays joinable. Lives here rather than in the endpoint so the
 * client can size its own waiting window to match, instead of guessing.
 */
export const ROOM_TTL_MS = 10 * 60 * 1000;

/**
 * How briskly to re-read a room while waiting for the other side.
 *
 * Every read is a function call and a blob read, so the cadence follows where
 * the player's attention is rather than the clock alone. Almost every join
 * happens in the first few seconds, right after a code is read out or a QR is
 * scanned, so that stretch is worth polling hard; a table left open for
 * minutes is not, and a table on a screen nobody is looking at least of all.
 * The window is sized so that waiting three minutes costs fewer reads than
 * the flat 1.5-second cadence did, while a join in the first twenty seconds
 * arrives sooner.
 */
export const POLL_EAGER_MS = 1000;
export const POLL_STEADY_MS = 3000;
export const POLL_PATIENT_MS = 8000;
/** A tab in the background is nobody watching; it wakes on `visibilitychange`. */
export const POLL_HIDDEN_MS = 15_000;
export const EAGER_UNTIL_MS = 20_000;
export const STEADY_UNTIL_MS = 90_000;

export function answerPollDelay(waitedMs: number, hidden = false): number {
	if (hidden) return POLL_HIDDEN_MS;
	if (waitedMs < EAGER_UNTIL_MS) return POLL_EAGER_MS;
	if (waitedMs < STEADY_UNTIL_MS) return POLL_STEADY_MS;
	return POLL_PATIENT_MS;
}

export interface Room {
	code: string;
	/** Epoch ms after which the room is gone; sent by the server, not assumed. */
	expiresAt: number;
	/** When the room was made — the thing that tells a recycled code apart. */
	createdAt: number;
	/** Which generation of the offer is in the room right now. */
	rev: number;
}

/** What is in a room at the moment. */
export interface RoomState {
	offer: string | null;
	answer: string | null;
	rev: number;
	createdAt: number;
	/** When it stops being joinable; a re-offer moves this forward. */
	expiresAt: number;
}

/** Host: publish the offer, get a fresh room code. */
export async function createRoom(offer: string): Promise<Room> {
	return publishOffer(BASE, offer, 'Could not create a room');
}

/**
 * Host: put a new offer in a room that already exists, because the connection
 * made from the last one broke. The guest is watching `rev` for exactly this.
 */
export async function reoffer(code: string, offer: string): Promise<Room> {
	return publishOffer(`${BASE}?code=${encodeURIComponent(code)}`, offer, 'Could not reopen the room');
}

/** Everything in the room in one read. Null when the room has gone. */
export async function fetchRoom(code: string): Promise<RoomState | null> {
	const failure = 'Could not reach the server';
	const res = await send(`${BASE}?code=${encodeURIComponent(code)}`, undefined, failure);
	if (res.status === 404) return null;
	if (!res.ok) throw new SignalError(failure, res.status);
	const body = (await res.json()) as Partial<RoomState>;
	const createdAt = body.createdAt ?? Date.now();
	return {
		offer: body.offer ?? null,
		answer: body.answer ?? null,
		rev: body.rev ?? 1,
		createdAt,
		// An older server sends no expiry; a room then lives its original life.
		expiresAt: body.expiresAt ?? createdAt + ROOM_TTL_MS
	};
}

/** Guest: fetch the host's offer for a room code (throws if the code is wrong/expired). */
export async function fetchOffer(code: string): Promise<string> {
	const room = await fetchRoom(code);
	if (!room?.offer) throw new Error('Room not found');
	return room.offer;
}

/** Host: poll for the guest's answer (null until they join). */
export async function fetchAnswer(code: string): Promise<string | null> {
	try {
		return (await fetchRoom(code))?.answer ?? null;
	} catch {
		return null;
	}
}

/** Guest: send the answer back to the host's room. */
export async function postAnswer(code: string, answer: string): Promise<void> {
	const failure = 'Could not send the reply';
	const res = await send(
		`${BASE}?code=${encodeURIComponent(code)}`,
		{
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ answer })
		},
		failure
	);
	if (!res.ok) throw new SignalError(failure, res.status);
}

/**
 * Give the room up. Best effort: it expires on its own anyway, and the point
 * is only to stop it being offered to anyone in the meantime.
 */
export async function closeRoom(code: string): Promise<void> {
	try {
		await fetch(`${BASE}?code=${encodeURIComponent(code)}`, { method: 'DELETE' });
	} catch {
		/* it will expire by itself */
	}
}

async function publishOffer(url: string, offer: string, failure: string): Promise<Room> {
	const res = await send(
		url,
		{
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ offer })
		},
		failure
	);
	if (!res.ok) throw new SignalError(failure, res.status);
	const body = (await res.json()) as Partial<Room>;
	const createdAt = body.createdAt ?? Date.now();
	return {
		code: body.code ?? '',
		// An older server sends neither of these; fall back rather than treat
		// the room as already expired.
		expiresAt: body.expiresAt ?? createdAt + ROOM_TTL_MS,
		createdAt,
		rev: body.rev ?? 1
	};
}
