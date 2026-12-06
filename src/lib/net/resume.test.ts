import { describe, it, expect } from 'vitest';
import type { GameState } from '$lib/game/state';
import type { StorageLike } from '$lib/partners/types';
import { ROOM_TTL_MS } from './signal';
import {
	SESSION_KEY,
	afterFailure,
	clearSession,
	isResume,
	loadSession,
	newSid,
	resumable,
	saveSession,
	type SavedSession
} from './resume';

function fakeStorage(seed: Record<string, string> = {}): StorageLike {
	const mem = new Map(Object.entries(seed));
	return {
		getItem: (k) => mem.get(k) ?? null,
		setItem: (k, v) => void mem.set(k, v),
		removeItem: (k) => void mem.delete(k)
	};
}

const NOW = 1_700_000_000_000;

function session(over: Partial<SavedSession> = {}): SavedSession {
	return {
		sid: 'match-1',
		role: 'host',
		seat: 0,
		code: '4821',
		roomAt: NOW - 1000,
		rev: 1,
		state: { phase: 'play' } as unknown as GameState,
		peerId: 'peer-1',
		peerName: 'Jo',
		updatedAt: NOW - 1000,
		...over
	};
}

describe('sid', () => {
	it('mints a different id every time', () => {
		const ids = new Set(Array.from({ length: 50 }, newSid));
		expect(ids.size).toBe(50);
		expect([...ids][0].length).toBeGreaterThan(8);
	});

	it('resumes only when both sides name the same match', () => {
		expect(isResume('a', 'a')).toBe(true);
		expect(isResume('a', 'b')).toBe(false);
		// A peer that sends no id knows nothing of this match: an older build, a
		// first pairing, or someone who guessed the room code.
		expect(isResume('a', undefined)).toBe(false);
		expect(isResume('a', null)).toBe(false);
		expect(isResume(null, 'a')).toBe(false);
		expect(isResume(null, null)).toBe(false);
	});
});

describe('resumable', () => {
	it('accepts a record whose room is still open', () => {
		expect(resumable(session(), NOW)).toBe(true);
	});

	it('refuses one whose room has expired, however recent the game', () => {
		expect(resumable(session({ roomAt: NOW - ROOM_TTL_MS - 1, updatedAt: NOW }), NOW)).toBe(false);
	});

	it('refuses a malformed record', () => {
		expect(resumable(null, NOW)).toBe(false);
		expect(resumable(session({ sid: '' }), NOW)).toBe(false);
		expect(resumable(session({ code: 'abcd' }), NOW)).toBe(false);
		expect(resumable(session({ role: 'spectator' as 'host' }), NOW)).toBe(false);
		expect(resumable(session({ state: null as unknown as GameState }), NOW)).toBe(false);
	});
});

describe('the saved session', () => {
	it('round-trips through storage', () => {
		const s = fakeStorage();
		saveSession(s, session());
		expect(loadSession(s, NOW)?.sid).toBe('match-1');
		clearSession(s);
		expect(loadSession(s, NOW)).toBeNull();
	});

	it('follows the room as it was extended, not the original ten minutes', () => {
		// Each re-offer buys the room more time, and the saved session carries
		// that expiry: a match waiting through a long absence is still
		// resumable well after the room's first ten minutes are up.
		const held = fakeStorage();
		saveSession(held, session({ roomAt: NOW - ROOM_TTL_MS - 1, roomUntil: NOW + 60_000 }));
		expect(loadSession(held, NOW)?.sid).toBe('match-1');

		const gone = fakeStorage();
		saveSession(gone, session({ roomAt: NOW, roomUntil: NOW - 1 }));
		expect(loadSession(gone, NOW)).toBeNull();
	});

	it('hands back nothing for a stale or unreadable record', () => {
		const stale = fakeStorage();
		saveSession(stale, session({ roomAt: NOW - ROOM_TTL_MS - 1 }));
		expect(loadSession(stale, NOW)).toBeNull();

		expect(loadSession(fakeStorage({ [SESSION_KEY]: 'not json' }), NOW)).toBeNull();
	});
});

describe('what a failed connection is worth', () => {
	const host = {
		peerLeft: false,
		roomAlive: true,
		hasMatch: true,
		role: 'host' as const
	};

	it('rebuilds a match in progress, whichever side we are', () => {
		expect(afterFailure('closed', host)).toBe('rebuild');
		expect(afterFailure('closed', { ...host, role: 'guest' })).toBe('rebuild');
		expect(afterFailure('timeout', { ...host, role: 'guest' })).toBe('rebuild');
	});

	it('stops when they said goodbye, room or no room', () => {
		expect(afterFailure('closed', { ...host, peerLeft: true })).toBe('stop');
		expect(afterFailure('timeout', { ...host, peerLeft: true })).toBe('stop');
	});

	it('stops once the room the two met in has gone', () => {
		expect(afterFailure('closed', { ...host, roomAlive: false })).toBe('stop');
		expect(afterFailure('timeout', { ...host, roomAlive: false })).toBe('stop');
	});

	it('retries a handshake that never opened, from either side', () => {
		// The other device is still in this same handshake: the host puts a
		// fresh offer in the room, the guest watches the room for it.
		const pairing = { ...host, hasMatch: false };
		expect(afterFailure('timeout', pairing)).toBe('rebuild');
		expect(afterFailure('timeout', { ...pairing, role: 'guest' })).toBe('rebuild');
	});

	it('offers the room again only from the host when a pairing drops out', () => {
		// A host that has gone comes back with a new table, not the old room,
		// so a guest waiting there would be waiting on nobody.
		const pairing = { ...host, hasMatch: false };
		expect(afterFailure('closed', pairing)).toBe('rebuild');
		expect(afterFailure('closed', { ...pairing, role: 'guest' })).toBe('stop');
		expect(afterFailure('closed', { ...pairing, role: null })).toBe('stop');
	});
});
