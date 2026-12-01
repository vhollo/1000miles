/**
 * Invitations between saved partners.
 *
 * The pure half: reading the invitation out of the URL a tapped notification
 * opens the app with, and deciding which of two phones gives up its own room
 * when both people invited each other at the same moment.
 */

/** An invitation as it reaches us: which room, and who opened it. */
export interface Invite {
	/** 4-digit room code. */
	code: string;
	/** The partner's name, as we have it saved. */
	from: string;
}

/** The name shown when an invitation arrives without one. */
export const UNKNOWN_PARTNER = 'A friend';

/**
 * Read `#c=1234&n=Jo` — the hash the service worker opens the app at when a
 * notification is tapped with no window already running.
 *
 * Returns null for anything else, including the direct-pairing hashes
 * (`#j=` / `#a=`), which carry SDP blobs rather than a room code.
 */
export function readInviteHash(hash: string): Invite | null {
	const params = new URLSearchParams(hash.replace(/^#/, ''));
	const code = params.get('c');
	if (!code || !/^\d{4}$/.test(code)) return null;
	const from = params.get('n')?.trim();
	return { code, from: from && from.length > 0 ? from : UNKNOWN_PARTNER };
}

/**
 * Both partners opened a room for each other within the same breath, so there
 * are two rooms and nobody in either. Exactly one side has to abandon its own
 * room and join the other's.
 *
 * Both phones know both peer ids, so comparing them settles it identically on
 * each side with no extra message: the lower id keeps hosting, the higher one
 * yields. Equal ids can only mean the same device, where there is nothing to
 * resolve, so it keeps hosting.
 */
export function yieldsTo(myPeerId: string, theirPeerId: string): boolean {
	return theirPeerId < myPeerId;
}
