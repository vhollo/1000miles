import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	MAX_SDP_CHARS,
	allocRoom,
	deleteRoom,
	getRoom,
	reofferRoom,
	saveRoom
} from '$lib/net/room-store.server';
import { ROOM_TTL_MS } from '$lib/net/signal';
import { readJson } from '$lib/server/http';

/**
 * Rendezvous for the 4-digit room codes: the host parks an SDP offer, the guest
 * picks it up and leaves an answer behind. Rooms expire, and expiry is checked
 * lazily on read — see `$lib/net/room-store.server`.
 *
 * A room outlives the connection made in it: a host whose connection broke
 * POSTs a fresh offer to the same code (`?code=`), which the guest spots by the
 * `rev` going up. That is what lets a match be picked up again rather than
 * being lost with the data channel.
 */

export const prerender = false;

/** Reject an oversized blob rather than storing it. */
const tooBig = (s: string) => s.length > MAX_SDP_CHARS;

export const POST: RequestHandler = async ({ url, request }) => {
	const { offer } = await readJson(request);
	if (typeof offer !== 'string' || !offer) return json({ error: 'offer required' }, { status: 400 });
	if (tooBig(offer)) return json({ error: 'offer too large' }, { status: 413 });

	// With a code: the same room, a new offer. Without: a brand-new room.
	const code = url.searchParams.get('code');
	if (code) {
		const room = await reofferRoom(code, offer);
		if (!room) return json({ error: 'not found' }, { status: 404 });
		return json({ code, rev: room.rev, createdAt: room.createdAt, expiresAt: room.expiresAt });
	}

	const fresh = await allocRoom(offer);
	return json(fresh);
};

export const GET: RequestHandler = async ({ url }) => {
	const code = url.searchParams.get('code');
	if (!code) return json({ error: 'code required' }, { status: 400 });
	const room = await getRoom(code);
	if (!room) return json({ error: 'not found' }, { status: 404 });
	return json({
		offer: room.offer,
		answer: room.answer,
		rev: room.rev,
		createdAt: room.createdAt,
		expiresAt: room.expiresAt
	});
};

export const PUT: RequestHandler = async ({ url, request }) => {
	const code = url.searchParams.get('code');
	if (!code) return json({ error: 'code required' }, { status: 400 });
	const room = await getRoom(code);
	if (!room) return json({ error: 'not found' }, { status: 404 });
	const { answer } = await readJson(request);
	if (typeof answer !== 'string' || !answer)
		return json({ error: 'answer required' }, { status: 400 });
	if (tooBig(answer)) return json({ error: 'answer too large' }, { status: 413 });
	room.answer = answer;
	await saveRoom(code, room);
	return json({ ok: true, rev: room.rev });
};

/** The host has given up on this room, so stop anyone else finding it. */
export const DELETE: RequestHandler = async ({ url }) => {
	const code = url.searchParams.get('code');
	if (!code) return json({ error: 'code required' }, { status: 400 });
	await deleteRoom(code);
	return json({ ok: true });
};
