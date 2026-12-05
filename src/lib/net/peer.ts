import { decode, encode } from './codec';
import { STALE_GRACE_MS, isFatal, isTransient } from './liveness';
import type { NetMessage } from './protocol';
import type { Transport } from './transport';

// Hard cap on gathering, for the case where nothing ever answers.
const ICE_TIMEOUT = 9000;
// Once candidates stop arriving we're done in practice. TURN relays that are
// unreachable never report anything at all, so without this the handshake sat
// out the full timeout every time — painfully obvious when the two players are
// stood next to each other scanning a QR code.
const ICE_SETTLE = 1200;
// With no ICE servers there is nothing to wait on but the local interfaces,
// which answer at once. This is the offline QR path, where both players are
// standing over the same spinner.
const ICE_SETTLE_LOCAL = 300;

/** A connection, optionally forced through TURN for a route that has failed. */
function connection(iceServers: RTCIceServer[], relayOnly = false): RTCPeerConnection {
	return new RTCPeerConnection({
		iceServers,
		...(relayOnly ? { iceTransportPolicy: 'relay' as RTCIceTransportPolicy } : {})
	});
}

class PeerTransport implements Transport {
	onmessage: ((msg: NetMessage) => void) | null = null;
	onopen: (() => void) | null = null;
	onclose: (() => void) | null = null;
	onstale: (() => void) | null = null;
	onlive: (() => void) | null = null;
	open = false;

	#pc: RTCPeerConnection;
	#ch: RTCDataChannel | null = null;
	/** Set once this transport is finished with, so nothing fires twice. */
	#dead = false;
	/** Running while the path is gone and we are waiting to see if it returns. */
	#grace: ReturnType<typeof setTimeout> | null = null;

	constructor(pc: RTCPeerConnection) {
		this.#pc = pc;
		// `disconnected` is not a death: ICE can find a path again on its own,
		// and the data channel survives it (SCTP buffers and retransmits). Only
		// `failed` and `closed` are final — see `isFatal` in ./liveness.
		pc.addEventListener('connectionstatechange', () => {
			const state = pc.connectionState;
			if (isFatal(state)) this.#die();
			else if (isTransient(state)) this.#enterStale();
			else if (state === 'connected') this.live();
		});
	}

	attachChannel(ch: RTCDataChannel): void {
		this.#ch = ch;
		ch.onopen = () => {
			this.open = true;
			this.onopen?.();
		};
		ch.onclose = () => this.#die();
		ch.onmessage = (e) => {
			try {
				this.onmessage?.(JSON.parse(e.data) as NetMessage);
			} catch {
				/* ignore malformed frames */
			}
		};
	}

	/**
	 * ICE has lost the path: report it and start the clock. Only a real path
	 * failure gets here — a peer that has merely stopped answering the
	 * application heartbeat is reported as stale by the store, but is not put
	 * on a deadline, because the peer may just be a phone in someone's pocket.
	 */
	#enterStale(): void {
		if (this.#dead || this.#grace) return;
		this.#grace = setTimeout(() => {
			this.#grace = null;
			this.#die();
		}, STALE_GRACE_MS);
		this.onstale?.();
	}

	/**
	 * The path is working again — either ICE says so, or frames have started
	 * arriving before it noticed. The channel never closed, so nothing reopens.
	 */
	live(): void {
		if (this.#dead) return;
		const wasStale = this.#grace !== null;
		this.#clearGrace();
		if (wasStale && this.open && this.#ch?.readyState === 'open') this.onlive?.();
	}

	/** Host only: complete the handshake with the guest's answer code. */
	async accept(answerCode: string): Promise<void> {
		const answer = await decode<RTCSessionDescriptionInit>(answerCode);
		await this.#pc.setRemoteDescription(answer);
	}

	send(msg: NetMessage): void {
		if (this.#ch?.readyState === 'open') this.#ch.send(JSON.stringify(msg));
	}

	close(): void {
		// Mark it dead first, so the channel's own close event doesn't report a
		// lost connection to a store that has already moved on.
		this.#dead = true;
		this.#clearGrace();
		try {
			this.#ch?.close();
		} catch {
			/* noop */
		}
		try {
			this.#pc.close();
		} catch {
			/* noop */
		}
		this.open = false;
	}

	#die(): void {
		if (this.#dead) return;
		this.#dead = true;
		this.#clearGrace();
		this.open = false;
		this.onclose?.();
	}

	#clearGrace(): void {
		if (this.#grace) {
			clearTimeout(this.#grace);
			this.#grace = null;
		}
	}
}

/** Host: create the channel and an offer code to share with the guest. */
export async function createHost(
	iceServers: RTCIceServer[],
	relayOnly = false
): Promise<{ transport: PeerTransport; offerCode: string }> {
	const pc = connection(iceServers, relayOnly);
	const transport = new PeerTransport(pc);
	transport.attachChannel(pc.createDataChannel('game', { ordered: true }));

	await pc.setLocalDescription(await pc.createOffer());
	await iceGatheringComplete(pc, iceServers.length === 0);

	return { transport, offerCode: await encode(pc.localDescription) };
}

/** Guest: consume the host's offer and produce an answer code to send back. */
export async function createGuest(
	offerCode: string,
	iceServers: RTCIceServer[],
	relayOnly = false
): Promise<{ transport: PeerTransport; answerCode: string }> {
	const pc = connection(iceServers, relayOnly);
	const transport = new PeerTransport(pc);
	pc.addEventListener('datachannel', (e) => transport.attachChannel(e.channel));

	const offer = await decode<RTCSessionDescriptionInit>(offerCode);
	await pc.setRemoteDescription(offer);
	await pc.setLocalDescription(await pc.createAnswer());
	await iceGatheringComplete(pc, iceServers.length === 0);

	return { transport, answerCode: await encode(pc.localDescription) };
}

export type { PeerTransport };

/**
 * Resolve once the ICE candidates have been gathered (so they're inlined in
 * the SDP — we have no channel to trickle them). Settles shortly after the
 * last candidate arrives rather than waiting for every configured server, and
 * gives up entirely at `ICE_TIMEOUT`. On a LAN the host candidates arrive
 * almost immediately.
 */
function iceGatheringComplete(pc: RTCPeerConnection, localOnly = false): Promise<void> {
	if (pc.iceGatheringState === 'complete') return Promise.resolve();
	const settleMs = localOnly ? ICE_SETTLE_LOCAL : ICE_SETTLE;
	return new Promise((resolve) => {
		let settle: ReturnType<typeof setTimeout> | undefined;
		const finish = () => {
			pc.removeEventListener('icegatheringstatechange', check);
			pc.removeEventListener('icecandidate', onCandidate);
			clearTimeout(settle);
			clearTimeout(cap);
			resolve();
		};
		const check = () => {
			if (pc.iceGatheringState === 'complete') finish();
		};
		const onCandidate = (e: RTCPeerConnectionIceEvent) => {
			if (!e.candidate) return finish(); // the null candidate ends gathering
			clearTimeout(settle);
			settle = setTimeout(finish, settleMs);
		};
		const cap = setTimeout(finish, ICE_TIMEOUT);
		pc.addEventListener('icegatheringstatechange', check);
		pc.addEventListener('icecandidate', onCandidate);
	});
}
