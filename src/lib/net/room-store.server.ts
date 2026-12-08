/**
 * The signalling rooms themselves, in Netlify Blobs.
 *
 * Split out of the endpoint so the push-invite endpoint can check that a code
 * refers to a real, live room before it will notify anyone about it.
 */

import { blobStore } from '$lib/server/blobs';
import { ROOM_TTL_MS } from './signal';

export interface RoomRecord {
	offer: string;
	answer: string | null;
	createdAt: number;
	/**
	 * Which generation of the offer this is. A host whose connection broke
	 * publishes a fresh offer into the same room; the guest watches this number
	 * to tell the new offer from the one it already answered.
	 *
	 * Optional because rooms written before re-offering existed have none;
	 * `getRoom` fills it in, so everything downstream can count on it.
	 */
	rev?: number;
	/**
	 * When this room stops being joinable. A re-offer pushes it forward: two
	 * people who are still trying to reach each other have not finished with
	 * the room they met in, and a match can easily outlive the ten minutes a
	 * fresh table gets.
	 *
	 * Optional because rooms written before this existed have none; `getRoom`
	 * settles it from `createdAt`, so everything downstream can count on it.
	 */
	expiresAt?: number;
}

/** A room as `getRoom` hands it over: `rev` and `expiresAt` settled. */
export type LiveRoom = RoomRecord & { rev: number; expiresAt: number };

/** When a room runs out, for records old and new. */
const expiryOf = (room: RoomRecord): number => room.expiresAt ?? room.createdAt + ROOM_TTL_MS;

/**
 * A compressed SDP blob is a few hundred characters. This is room to spare,
 * and it stops the endpoint being a place to park arbitrary data — the push
 * endpoints have had their limits in one place from the start, this one had
 * none at all.
 */
export const MAX_SDP_CHARS = 8000;

/**
 * The rooms themselves. On a plain `vite dev` server there is no Netlify
 * Blobs environment and `blobStore` stands in with a Map that lives as long
 * as the dev server process — see `$lib/server/blobs`.
 */
const store = () => blobStore('millebornes-signal');

/** Read a room, treating an expired one as absent (and tidying it away). */
export async function getRoom(code: string): Promise<LiveRoom | null> {
	const room = (await store().get(code, { type: 'json' })) as RoomRecord | null;
	if (!room) return null;
	if (Date.now() > expiryOf(room)) {
		await store().delete(code);
		return null;
	}
	// Rooms written before re-offering existed have no `rev`; they are all the
	// first generation.
	return { ...room, rev: room.rev ?? 1, expiresAt: expiryOf(room) };
}

export async function saveRoom(code: string, room: RoomRecord): Promise<void> {
	await store().setJSON(code, room);
}

/**
 * Put a fresh offer in a room that already exists: the same two people meeting
 * again after their connection broke. The answer to the previous offer is no
 * use against this one, so it goes, and `rev` moves on to say so.
 */
export async function reofferRoom(code: string, offer: string): Promise<LiveRoom | null> {
	const room = await getRoom(code);
	if (!room) return null;
	const next: LiveRoom = {
		...room,
		offer,
		answer: null,
		rev: room.rev + 1,
		// Someone is still at this table. `createdAt` stays where it is: it is
		// what tells this room from a later one that reused the same code.
		expiresAt: Date.now() + ROOM_TTL_MS
	};
	await saveRoom(code, next);
	return next;
}

/** Give a room up early, so nothing goes on advertising a table nobody watches. */
export async function deleteRoom(code: string): Promise<void> {
	await store().delete(code);
}

/**
 * Claim an unused 4-digit code. `onlyIfNew` makes the write itself the test,
 * so two hosts creating rooms at the same moment can't land on one code and
 * have the second silently overwrite the first one's offer.
 */
export async function allocRoom(
	offer: string
): Promise<{ code: string; createdAt: number; expiresAt: number; rev: number }> {
	const createdAt = Date.now();
	for (let i = 0; i < 25; i++) {
		const code = String(Math.floor(1000 + Math.random() * 9000));
		if (await getRoom(code)) continue; // taken, and still live
		const res = await store().setJSON(
			code,
			{
				offer,
				answer: null,
				createdAt,
				rev: 1,
				expiresAt: createdAt + ROOM_TTL_MS
			} satisfies RoomRecord,
			{ onlyIfNew: true }
		);
		if (res.modified) return { code, createdAt, expiresAt: createdAt + ROOM_TTL_MS, rev: 1 };
	}
	throw new Error('no free room code');
}
