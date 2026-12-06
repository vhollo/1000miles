/**
 * Picking a match up again after the connection, the tab, or the whole app has
 * gone away.
 *
 * Until now a match was identified by the transport carrying it, so a second
 * connection could only ever be a new game. Two pure pieces change that, and
 * neither needs a browser to test:
 *
 *   - `sid`, the match's own identity. It is minted by the host, travels only
 *     inside the encrypted data channel, and is what tells a peer coming back
 *     apart from a stranger who guessed the four-digit room code.
 *   - the record that survives a reload, and the rule for when it is still
 *     worth offering: the room the two of them met in is also the only way
 *     back to each other, so the room's lifetime is the limit.
 */

import { bytesToB64url } from '$lib/bytes';
import type { GameState } from '$lib/game/state';
import type { StorageLike } from '$lib/partners/types';
import { ROOM_TTL_MS } from './signal';

export const SESSION_KEY = 'millebornes:online:v1';

export interface SavedSession {
	/** The match identity both peers agree on. */
	sid: string;
	role: 'host' | 'guest';
	seat: 0 | 1;
	/** The room they met in — and where they can meet again. */
	code: string;
	/** When that room was created, so a recycled code isn't mistaken for it. */
	roomAt: number;
	/**
	 * When the room stops being joinable. Separate from `roomAt` because a
	 * re-offer pushes the expiry forward while `roomAt` stays put. Optional:
	 * sessions saved before this existed have only the original ten minutes.
	 */
	roomUntil?: number;
	/** The offer generation last published (host) or answered (guest). */
	rev: number;
	state: GameState;
	/** Who the other player is, so the board and the offer can name them. */
	peerId: string;
	peerName: string;
	updatedAt: number;
}

/** A match identity: random, and never sent anywhere but to the other peer. */
export function newSid(): string {
	return bytesToB64url(crypto.getRandomValues(new Uint8Array(12)));
}

/**
 * Is the peer that just said hello the one we were already playing?
 *
 * Both sides must name the same match. An absent id means a peer that knows
 * nothing of this match — a first pairing, an older build, or someone who
 * guessed the room code — and is never a resumption.
 */
export function isResume(mySid: string | null, theirSid: string | null | undefined): boolean {
	return !!mySid && !!theirSid && mySid === theirSid;
}

/** Is this saved match still worth offering to go back to? */
export function resumable(rec: SavedSession | null, now = Date.now()): rec is SavedSession {
	if (!rec || typeof rec !== 'object') return false;
	if (typeof rec.sid !== 'string' || !rec.sid) return false;
	if (typeof rec.code !== 'string' || !/^\d{4}$/.test(rec.code)) return false;
	if (typeof rec.roomAt !== 'number') return false;
	if (rec.role !== 'host' && rec.role !== 'guest') return false;
	if (!rec.state || typeof rec.state !== 'object') return false;
	// Once the room has expired there is no rendezvous left, so there is
	// nothing to offer however recent the game itself is.
	return now < (rec.roomUntil ?? rec.roomAt + ROOM_TTL_MS);
}

export function loadSession(storage: StorageLike, now = Date.now()): SavedSession | null {
	try {
		const raw = storage.getItem(SESSION_KEY);
		if (!raw) return null;
		const rec = JSON.parse(raw) as SavedSession;
		return resumable(rec, now) ? rec : null;
	} catch {
		return null;
	}
}

export function saveSession(storage: StorageLike, rec: SavedSession): void {
	try {
		storage.setItem(SESSION_KEY, JSON.stringify(rec));
	} catch {
		/* storage full / unavailable — resuming is a convenience, not a promise */
	}
}

export function clearSession(storage: StorageLike): void {
	try {
		storage.removeItem(SESSION_KEY);
	} catch {
		/* noop */
	}
}

/**
 * What a connection that has stopped working leaves us: either something to
 * build a second connection for, or the end of the session.
 */
export interface FailureContext {
	/** They sent `bye`. Nobody is waiting in the room, whatever else is true. */
	peerLeft: boolean;
	/** The room the two met in is still ours and still joinable. */
	roomAlive: boolean;
	/** A match is under way: dealt, in hand, and with an id to prove it by. */
	hasMatch: boolean;
	role: 'host' | 'guest' | null;
}

/**
 * Whether a failed connection is worth replacing, given how it failed.
 *
 * `timeout` is a handshake that never opened: the other side is still in this
 * same handshake, so both roles try again — the host with a fresh offer in the
 * room, the guest by watching for it.
 *
 * `closed` is a connection that went away. A match in progress is worth
 * rebuilding either way, but a pairing that never got as far as a game is only
 * worth retrying from the host: the guest has no room of its own to re-offer
 * into, and a host that has gone will come back with a new table rather than
 * the old room, so waiting on it would be waiting on nobody.
 */
export function afterFailure(
	trigger: 'closed' | 'timeout',
	c: FailureContext
): 'rebuild' | 'stop' {
	if (c.peerLeft || !c.roomAlive) return 'stop';
	if (c.hasMatch) return 'rebuild';
	if (trigger === 'timeout') return 'rebuild';
	return c.role === 'host' ? 'rebuild' : 'stop';
}
