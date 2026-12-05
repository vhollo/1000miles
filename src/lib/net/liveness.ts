/**
 * Telling "they are thinking" from "they are gone".
 *
 * WebRTC reports a path that has broken, but not one that has quietly stopped
 * delivering: a laptop that slept, or a carrier NAT that dropped its mapping,
 * both leave a data channel still reporting `open` whose frames arrive nowhere.
 * So the two peers also keep an application-level heartbeat — anything received
 * counts as proof of life, and when nothing has been received for a while we
 * send a `ping` to provoke some.
 *
 * Pure, so the cadence can be tested without a clock or a connection.
 */

/** Nothing received for this long: ask the peer to say something. */
export const HEARTBEAT_MS = 5000;
/** Nothing received for this long: treat the peer as out of reach for now. */
export const STALE_AFTER_MS = 12_000;
/** How long an ICE path may stay `disconnected` before we give up on it. */
export const STALE_GRACE_MS = 10_000;

export interface Liveness {
	/** Send a `ping` now. */
	ping: boolean;
	/** Treat the connection as stale — reconnecting, not dead. */
	stale: boolean;
}

/**
 * What to do, given when we last heard anything at all from the peer.
 *
 * `pongSeen` is what keeps this compatible with a peer on an older build: one
 * that has never answered a `ping` may simply not know the message, so its
 * silence is no evidence and the verdict is left to WebRTC's own connection
 * state. A peer that has answered once is expected to keep answering.
 */
export function liveness(now: number, lastRx: number, pongSeen: boolean): Liveness {
	const quiet = now - lastRx;
	return {
		ping: quiet >= HEARTBEAT_MS,
		stale: pongSeen && quiet >= STALE_AFTER_MS
	};
}

/**
 * Connection states there is no coming back from.
 *
 * `disconnected` is deliberately absent: the WebRTC specification makes it a
 * transient state that ICE can recover from on its own, and the data channel
 * usually survives it. Treating it as fatal ends matches that a few seconds in
 * a lift would not have cost.
 */
export function isFatal(state: RTCPeerConnectionState): boolean {
	return state === 'failed' || state === 'closed';
}

/** A connection that is in trouble but may still come back by itself. */
export function isTransient(state: RTCPeerConnectionState): boolean {
	return state === 'disconnected';
}
