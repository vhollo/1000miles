import type { Invite } from '$lib/net/invite';

/**
 * The one invitation waiting to be acted on.
 *
 * The root layout hears about invitations wherever we happen to be in the app
 * (the service worker posts them to every open window), while only the online
 * page knows how to join a room. This hands them over.
 *
 * It is a field rather than a navigation hash on purpose: the online page may
 * already be the page we are on, and then `onMount` would never run again —
 * which is exactly the case where two partners invite each other.
 */
class InviteBox {
	/** Set by whoever receives an invitation; cleared by whoever acts on it. */
	incoming = $state<Invite | null>(null);

	offer(invite: Invite): void {
		this.incoming = invite;
	}

	/** Read and clear in one go, so an invitation is only ever acted on once. */
	take(): Invite | null {
		const invite = this.incoming;
		this.incoming = null;
		return invite;
	}
}

export const invites = new InviteBox();
