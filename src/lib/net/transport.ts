import type { NetMessage } from './protocol';

/**
 * Minimal duplex message channel the store talks to. The WebRTC peer
 * ([peer.ts](./peer.ts)) implements it for real; tests implement a fake one,
 * so the store never depends on WebRTC directly.
 */
export interface Transport {
	send(msg: NetMessage): void;
	close(): void;
	readonly open: boolean;

	/** Single-consumer handlers, assigned by the store. */
	onmessage: ((msg: NetMessage) => void) | null;
	onopen: (() => void) | null;
	/** Gone for good: this transport will never carry anything again. */
	onclose: (() => void) | null;

	/**
	 * In trouble, but not necessarily over. `onstale` fires when the path has
	 * gone (ICE `disconnected`, or an application heartbeat that stopped coming
	 * back) and `onlive` when it is working again. Optional, because a fake
	 * transport in a test has no path to lose.
	 */
	onstale?: (() => void) | null;
	onlive?: (() => void) | null;

	/**
	 * Optional, and the other direction: traffic has started arriving again, so
	 * a path the transport had given up on is in fact working. Nothing else
	 * reaches in — whether to give up on a connection stays the transport's own
	 * decision, so there is one clock for it rather than two.
	 */
	live?(): void;
}
