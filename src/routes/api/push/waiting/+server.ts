import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { readJson } from '$lib/server/http';
import { getRoom } from '$lib/net/room-store.server';
import { MAX_TOKENS_PER_DEVICE, freshPending, getToken, hashKey } from '$lib/push/store';

/**
 * "Has a partner opened a room for me?"
 *
 * A partner invites us by spending the token *we* minted for them, so that
 * token also names our own mailbox: we created it, we handed it over, and the
 * two of us are the only ones who know it. Asking with it hands back nothing
 * the invitation itself wasn't already carrying — the 4-digit code of a room
 * that partner opened for us — and notifies nobody.
 *
 * This is what keeps an invitation between partners free of codes even when
 * the notification never got tapped: swiped away, phone switched off, or the
 * app opened by hand. It also settles two people inviting each other at the
 * same moment, since whoever asks second finds the first room and joins it
 * instead of opening a second one nobody is watching.
 *
 * Sends nothing, changes nothing: a lookup over at most one device's worth of
 * tokens.
 */
export const prerender = false;

export const POST: RequestHandler = async ({ request }) => {
	const body = await readJson(request);
	const tokens = (Array.isArray(body.tokens) ? body.tokens : [])
		.filter((t): t is string => typeof t === 'string' && t.length > 0)
		.slice(0, MAX_TOKENS_PER_DEVICE);
	if (tokens.length === 0) return json({ waiting: [] });

	const now = Date.now();
	const waiting: { token: string; code: string }[] = [];

	for (const token of tokens) {
		const record = await getToken(await hashKey(token));
		if (!record) continue;
		const pending = freshPending(record, now);
		if (!pending) continue;

		const room = await getRoom(pending.code);
		// The room must still be there, must be the very room this invitation
		// was about (codes get recycled), and must still be unanswered — once
		// somebody has joined, there is nothing left to pick up.
		if (!room || room.createdAt !== pending.roomAt || room.answer) continue;

		waiting.push({ token, code: pending.code });
	}

	return json({ waiting });
};
