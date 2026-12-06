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
/**
 * Nothing received for this long: the channel is not coming back on its own.
 *
 * This is the verdict WebRTC cannot give us. A path that broke is reported by
 * ICE; a path that stayed up while the frames stopped arriving is not, and
 * that is the ordinary case of a phone whose browser was put in the
 * background. Four unanswered `ping`s in a row is already pathological, and
 * the only cost of being wrong is one rebuilt connection — the match itself
 * survives it, and both peers meet again in the room they started from.
 */
export const DEAD_AFTER_MS = 20_000;
/** How long an ICE path may stay `disconnected` before we give up on it. */
export const STALE_GRACE_MS = 10_000;

export interface Liveness {
	/** Send a `ping` now. */
	ping: boolean;
	/** Treat the connection as stale — reconnecting, not dead. */
	stale: boolean;
	/** Stop waiting on this connection and build another one. */
	dead: boolean;
}

/**
 * What to do, given when we last heard anything at all from the peer.
 *
 * Three verdicts, in order of how sure they are: provoke a frame, say the
 * connection is being repaired, and finally stop waiting on it. The last one
 * exists because leaving it to WebRTC alone means never acting at all in the
 * one case this heartbeat is here for — frames that stopped arriving over a
 * path ICE still believes in.
 *
 * `pongSeen` is what keeps this compatible with a peer on an older build: one
 * that has never answered a `ping` may simply not know the message, so its
 * silence is no evidence and every verdict but `ping` is withheld. A peer that
 * has answered once is expected to keep answering.
 *
 * The caller is expected to restart the clock when its own tab comes back from
 * being hidden: our own suspension looks exactly like silence from the peer,
 * and the peer should not be blamed for it.
 */
export function liveness(now: number, lastRx: number, pongSeen: boolean): Liveness {
	const quiet = now - lastRx;
	return {
		ping: quiet >= HEARTBEAT_MS,
		stale: pongSeen && quiet >= STALE_AFTER_MS,
		dead: pongSeen && quiet >= DEAD_AFTER_MS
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
