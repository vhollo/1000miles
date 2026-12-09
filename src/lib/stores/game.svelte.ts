import { browser } from '$app/environment';
import {
	DEFAULT_TAKE_RULE,
	activePlayer,
	applyMove,
	createGame,
	legalMoves,
	nextHand as dealNextHand,
	playableCardIds,
	takeableDiscard
} from '$lib/game/engine';
import { chooseMove } from '$lib/game/ai';
import type { Card } from '$lib/game/cards';
import type { GameState, Move, PlayerIndex, TakeRule } from '$lib/game/state';
import { createGuest, createHost } from '$lib/net/peer';
import { extractCode } from '$lib/net/codec';
import {
	ROOM_TTL_MS,
	answerPollDelay,
	closeRoom,
	createRoom,
	fetchAnswer,
	fetchRoom,
	postAnswer,
	reoffer,
	type Room
} from '$lib/net/signal';
import { hasRelay, iceServers } from '$lib/net/ice';
import {
	afterFailure,
	clearSession,
	isResume,
	loadSession,
	newSid,
	saveSession,
	type SavedSession
} from '$lib/net/resume';
import { redactFor } from '$lib/net/redact';
import { GUEST_SEAT, HOST_SEAT, hostApplyGuestMove } from '$lib/net/session';
import type { Transport } from '$lib/net/transport';
import type { NetMessage } from '$lib/net/protocol';
import { HELLO_GRACE_MS, readHello, settleNames, type Hello } from '$lib/net/handshake';
import { liveness } from '$lib/net/liveness';

const STORAGE_KEY = 'millebornes:save:v1';
/**
 * The chosen discard rule, kept apart from the saved game: it is a standing
 * preference of this device, so it outlives any single match (and `clear()`,
 * which throws the game away).
 */
const RULE_KEY = 'millebornes:rule:v1';
const AI_DELAY = 750; // ms between AI moves, so the table is readable
/** Names used before the peers have introduced themselves. */
const ONLINE_NAMES: [string, string] = ['Host', 'Guest'];
/** How often the heartbeat loop looks at the clock. */
const HEART_TICK_MS = 2500;
/** A handshake this slow is worth mentioning, but not yet worth giving up on. */
const SLOW_CONNECT_MS = 8000;
/** A handshake this slow has failed. */
const CONNECT_TIMEOUT_MS = 20_000;
/** How many times a broken connection may be rebuilt before we stop trying. */
const MAX_REJOIN_TRIES = 5;

export type Role = 'host' | 'guest' | null;

/** The remembered discard rule, or the default when nothing is stored yet. */
function storedTakeRule(): TakeRule {
	if (!browser) return DEFAULT_TAKE_RULE;
	return localStorage.getItem(RULE_KEY) === 'any' ? 'any' : DEFAULT_TAKE_RULE;
}

/**
 * Where the connection stands.
 *
 * `stale` is the one that matters: the path has gone but may well come back, so
 * the table stays on screen and a move made meanwhile is held rather than
 * dropped. Only `lost` is final.
 */
export type NetPhase = 'offline' | 'connecting' | 'live' | 'stale' | 'rejoining' | 'lost';

/**
 * Reactive wrapper around the pure engine. Owns persistence + the AI auto-play
 * loop for offline play, and the host-authoritative protocol for online play.
 * Components only read `state` and call `play()`.
 */
export class GameStore {
	state = $state<GameState | null>(null);
	/** True while the AI is about to move (drives a "thinking" indicator). */
	thinking = $state(false);
	/**
	 * The rule the *next* game started on this device will be dealt under, as
	 * chosen by whoever starts it. A game in progress carries its own rule in
	 * `state.takeRule`, which is what the engine and the board read.
	 */
	takeRule = $state<TakeRule>(storedTakeRule());

	/* online */
	role = $state<Role>(null);
	seat = $state<PlayerIndex>(0);
	netPhase = $state<NetPhase>('offline');
	netError = $state<string | null>(null);
	/** Something worth saying while we are still waiting — not yet an error. */
	netNotice = $state<string | null>(null);
	/** True when the thing that failed is worth simply trying again. */
	canRetry = $state(false);
	/** The peer said goodbye, rather than the connection breaking under them. */
	peerLeft = $state(false);
	/** Who is on the other end, once they have said hello. */
	peer = $state<Hello | null>(null);
	/** True once the board names are decided — with or without a greeting. */
	namesSettled = $state(false);
	/** The peer has finished with the lobby. */
	peerReady = $state(false);
	/** The game proper has begun; the lobby hands over to the board. */
	started = $state(false);
	/** A capability the peer just handed us, for the lobby to store. */
	peerToken = $state<string | null>(null);

	/** Our own nickname and peer id, set from the partner store on start-up. */
	identity: Hello = { peerId: '', name: '' };

	#timer: ReturnType<typeof setTimeout> | null = null;
	#gen = 0; // bumped on new game / clear to invalidate stale AI timers
	#transport: Transport | null = null;
	#acceptAnswer: ((code: string) => Promise<void>) | null = null;
	#helloTimer: ReturnType<typeof setTimeout> | null = null;

	/* liveness */
	#heart: ReturnType<typeof setInterval> | null = null;
	/** When we last heard anything at all from the peer. */
	#lastRx = 0;
	/** Has this peer ever answered a ping? (An older build never will.) */
	#pongSeen = false;
	#pingN = 0;
	/** A move made while the path was down, waiting to be sent. */
	#held = $state<Move | null>(null);

	/* the match, as opposed to the connection carrying it */
	/** This match's own id. Minted by the host; never leaves the channel. */
	#sid: string | null = null;
	/** The room the two of them met in — and where they meet again. */
	#room: Room | null = null;
	/** Host: has the peer on this connection proved it belongs to this match? */
	#peerVerified = false;
	/** Has any connection of this session ever opened? Decides the relay retry. */
	#everOpen = false;
	#rejoinTries = 0;
	/** Dropped when the heartbeat stops, so our own suspension isn't blamed on the peer. */
	#onVisible: (() => void) | null = null;

	/* ---- queries ---- */

	get mode(): '1p' | '2p' | null {
		return this.state?.mode ?? null;
	}

	get isOnline(): boolean {
		return this.role !== null;
	}

	/**
	 * Is there a peer on the other end? True through a blip as well: `stale` is
	 * a connection being repaired, not a connection that has gone.
	 */
	get connected(): boolean {
		return this.netPhase === 'live' || this.netPhase === 'stale';
	}

	/** A move of ours is waiting for the path to come back. */
	get holdingMove(): boolean {
		return this.#held !== null;
	}

	/** A match in progress whose connection is being rebuilt. */
	get rebuilding(): boolean {
		return this.netPhase === 'rejoining' || (this.netPhase === 'connecting' && this.started);
	}

	/** Whose input is expected (the defender during a Coup Fourré). */
	get active(): PlayerIndex {
		return this.state ? activePlayer(this.state) : 0;
	}

	get legal(): Move[] {
		return this.state ? legalMoves(this.state) : [];
	}

	get playableIds(): Set<string> {
		return this.state ? playableCardIds(this.state) : new Set();
	}

	/**
	 * Scavenger mode: the card on top of the discard pile, when the player to move
	 * may claim it. `null` whenever the rule doesn't apply right now.
	 */
	get takeable(): Card | null {
		return this.state ? takeableDiscard(this.state) : null;
	}

	get isCoupFourre(): boolean {
		return this.state?.phase === 'coupFourre';
	}

	get isOver(): boolean {
		return this.state?.phase === 'gameOver';
	}

	/** Is the player we're waiting on the AI? (true → input is locked) */
	get awaitingAI(): boolean {
		const s = this.state;
		if (!s || s.phase === 'gameOver') return false;
		return s.players[activePlayer(s)].isAI;
	}

	/* ---- offline commands ---- */

	newGame(mode: '1p' | '2p', names?: [string, string], takeRule = this.takeRule): void {
		this.#resetOnline();
		this.#cancelAI();
		this.#gen++;
		this.state = createGame({ mode, names, takeRule });
		this.#persist();
		this.#scheduleAI();
	}

	/**
	 * Choose the discard rule for the game about to start. Remembered for next
	 * time, and — in the online lobby, where the host has already dealt by the
	 * time the choice is made — written into the dealt hand and broadcast, so
	 * the guest's board offers the same thing the host's does.
	 *
	 * Refused once the match is under way: the rule a hand is played under must
	 * not change mid-hand, and only the host decides it.
	 */
	setTakeRule(rule: TakeRule): void {
		if (this.started) return;
		if (this.role === 'guest') return;
		this.takeRule = rule;
		if (browser) localStorage.setItem(RULE_KEY, rule);
		if (!this.state) return;
		this.state.takeRule = rule;
		if (this.role === 'host') this.#broadcast();
		else this.#persist();
	}

	/** Restore an in-progress offline game from localStorage. */
	resume(): boolean {
		if (!browser) return false;
		const raw = localStorage.getItem(STORAGE_KEY);
		if (!raw) return false;
		try {
			this.#resetOnline();
			this.#gen++;
			this.state = migrateState(JSON.parse(raw) as GameState);
			this.#scheduleAI();
			return true;
		} catch {
			return false;
		}
	}

	/* ---- the single play entry point ---- */

	play(move: Move): void {
		if (!this.state) return;

		if (this.role === 'guest') {
			// Thin remote: only play on our turn; the host is authoritative.
			if (activePlayer(this.state) !== this.seat) return;
			// Mid-blip the channel still accepts frames, but nothing is getting
			// through. Hold the move and send it when the path is back, rather
			// than dropping it and leaving the player tapping a dead card.
			if (this.netPhase !== 'live') {
				if (this.netPhase === 'stale' || this.rebuilding) this.#held = move;
				return;
			}
			this.#transport?.send({ t: 'move', move });
			return;
		}

		if (this.role === 'host') {
			if (!this.connected || activePlayer(this.state) !== this.seat) return;
			this.state = applyMove(this.state, move);
			this.#broadcast();
			return;
		}

		// offline: solo / local pass-and-play (unchanged)
		if (this.awaitingAI) return;
		this.state = applyMove(this.state, move);
		this.#persist();
		this.#scheduleAI();
	}

	/** Deal the next hand of the ongoing match (running totals carry over). */
	nextHand(): void {
		if (!this.state) return;
		if (this.role === 'host') {
			this.state = dealNextHand(this.state);
			this.#broadcast();
		} else if (this.role === 'guest') {
			this.#transport?.send({ t: 'nextHand' });
		} else {
			this.state = dealNextHand(this.state);
			this.#persist();
			this.#scheduleAI();
		}
	}

	/** Start a brand-new match. Host re-deals + broadcasts; guest asks the host. */
	rematch(): void {
		if (this.role === 'host') {
			// Carry the players' real names into the new match, rather than
			// dropping back to the placeholders.
			const names = this.state
				? ([this.state.players[0].name, this.state.players[1].name] as [string, string])
				: ONLINE_NAMES;
			// A rematch is the same two people agreeing to play again, so it keeps
			// the rule they were just playing under.
			this.state = createGame({ mode: '2p', names, takeRule: this.state?.takeRule });
			this.#broadcast();
		} else if (this.role === 'guest') {
			this.#transport?.send({ t: 'rematch' });
		} else if (this.state) {
			this.newGame(
				this.state.mode,
				[this.state.players[0].name, this.state.players[1].name],
				this.state.takeRule
			);
		}
	}

	clear(): void {
		this.#cancelAI();
		this.#resetOnline();
		this.#gen++;
		this.state = null;
		if (browser) localStorage.removeItem(STORAGE_KEY);
	}

	/* ---- online setup ---- */

	/** Host: build the channel + offer code to share with the guest. */
	async beginHost(): Promise<string> {
		const servers = await iceServers();
		const { transport, offerCode } = await createHost(servers);
		this.#acceptAnswer = (code) => transport.accept(code);
		this.#attach('host', transport);
		return offerCode;
	}

	/** Host: finish the handshake with the guest's pasted answer. */
	async submitAnswer(code: string): Promise<void> {
		if (!this.#acceptAnswer) throw new Error('not hosting');
		await this.#acceptAnswer(extractCode(code));
	}

	/** Guest: consume the host's offer and return an answer code to send back. */
	async beginGuest(offerCode: string): Promise<string> {
		const servers = await iceServers();
		const { transport, answerCode } = await createGuest(extractCode(offerCode), servers);
		this.#attach('guest', transport);
		return answerCode;
	}

	/** Wire a connected transport into the store (also used by tests via a fake). */
	connectWith(role: 'host' | 'guest', transport: Transport): void {
		this.#attach(role, transport);
	}

	/* ---- online via 4-digit room code (Netlify signaling) ---- */

	/**
	 * Host: publish an offer, get a room code, and poll for the guest's answer.
	 *
	 * The watch runs for exactly as long as the room is joinable. A shorter
	 * window used to mean a table that had stopped listening while still
	 * telling the player how many minutes it had left — and a pushed invite,
	 * which may well be tapped minutes later, arriving at nobody.
	 */
	async hostRoom(): Promise<Room> {
		const servers = await iceServers();
		const { transport, offerCode } = await createHost(servers);
		this.#acceptAnswer = (code) => transport.accept(code);
		this.#attach('host', transport);
		const room = await createRoom(offerCode);
		this.#room = room;
		this.#pollForAnswer(room, room.expiresAt - Date.now());
		return room;
	}

	/** Lobby: tell the peer we are done here. */
	markReady(): void {
		this.#transport?.send({ t: 'ready' });
	}

	/** Lobby: hand the peer the capability to invite us later. */
	sendPartnerToken(token: string): void {
		this.#transport?.send({ t: 'partner', token });
	}

	/** Host: leave the lobby. Both sides follow `started` to the board. */
	startOnline(): void {
		if (this.role !== 'host') return;
		this.started = true;
		this.#transport?.send({ t: 'start' });
		this.#broadcast();
	}

	/** Guest: fetch the host's offer for a code and send back the answer. */
	async joinRoom(code: string): Promise<void> {
		const trimmed = code.trim();
		const servers = await iceServers();
		const room = await fetchRoom(trimmed);
		if (!room?.offer) throw new Error('Room not found');
		const { transport, answerCode } = await createGuest(room.offer, servers);
		// Remember which room, and which generation of its offer: both are what
		// let this guest find the host again if the connection breaks.
		this.#room = {
			code: trimmed,
			createdAt: room.createdAt,
			expiresAt: room.expiresAt,
			rev: room.rev
		};
		this.#attach('guest', transport);
		await postAnswer(trimmed, answerCode);
		this.#watchConnect();
	}

	/**
	 * Go back to a match this device was in: after a reload, after the app was
	 * closed, or after the connection was given up on. The record is only
	 * offered while the room the two of them met in is still alive, because
	 * that room is the only way back to each other.
	 */
	async resumeOnline(): Promise<boolean> {
		const rec = savedOnlineSession();
		if (!rec) return false;
		this.#cancelAI();
		this.#gen++;
		this.role = rec.role;
		this.seat = rec.seat;
		this.#sid = rec.sid;
		this.#room = {
			code: rec.code,
			createdAt: rec.roomAt,
			expiresAt: rec.roomUntil ?? rec.roomAt + ROOM_TTL_MS,
			rev: rec.rev
		};
		this.state = migrateState(rec.state);
		this.peer = { peerId: rec.peerId, name: rec.peerName };
		this.namesSettled = true;
		this.started = true;
		this.peerLeft = false;
		this.netError = null;
		this.#rejoinTries = 0;
		await this.#rejoin();
		return true;
	}

	/* ---- internals ---- */

	/**
	 * Bind a transport to this store. Two independent questions, because a
	 * second connection can be either kind of second chance:
	 *
	 * `carryMatch` is the whole of Stage 2: with it set, the match (its `sid`,
	 * its state, the fact that it has started) outlives the connection that was
	 * carrying it, and only the connection-level fields start again.
	 *
	 * `rebuild` says this transport replaces one that has just died, whether or
	 * not there is a match to carry. The caller has already cancelled what the
	 * dead connection left behind and said in `netNotice` what it is doing, so
	 * neither is done again here — bumping the generation a second time would
	 * cancel the very rebuild being attached.
	 */
	#attach(
		role: 'host' | 'guest',
		transport: Transport,
		opts: { carryMatch?: boolean; rebuild?: boolean } = {}
	): void {
		const { carryMatch = false, rebuild = carryMatch } = opts;
		if (!rebuild) {
			this.#cancelAI();
			this.#gen++;
			this.#rejoinTries = 0;
			// Nothing is known yet about whether this pair can reach each other
			// directly, which is what the relay retry asks about.
			this.#everOpen = false;
		}
		this.role = role;
		this.seat = role === 'host' ? HOST_SEAT : GUEST_SEAT;
		this.netPhase = transport.open ? 'live' : rebuild ? 'rejoining' : 'connecting';
		this.netError = null;
		if (!rebuild) this.netNotice = null;
		this.canRetry = false;
		this.#pongSeen = false;
		this.#peerVerified = false;
		this.#transport = transport;

		if (!carryMatch) {
			this.#held = null;
			this.peerLeft = false;
			this.peer = null;
			this.namesSettled = false;
			this.peerReady = false;
			this.started = false;
			this.peerToken = null;
			// The host owns the match, so it names it. The guest adopts the name
			// from the greeting, and from then on both can prove which match
			// they mean when they meet again.
			this.#sid = role === 'host' ? newSid() : null;
		}

		transport.onopen = () => {
			this.netPhase = 'live';
			this.netNotice = null;
			this.#everOpen = true;
			this.#rejoinTries = 0;
			this.#sayHello();
			this.#startHeart();
		};
		// The path has gone, but ICE may yet find another one — hold the table.
		transport.onstale = () => {
			if (this.netPhase === 'live') this.netPhase = 'stale';
		};
		transport.onlive = () => {
			this.netPhase = 'live';
			this.#rejoinTries = 0;
			this.#backOnline();
		};
		transport.onclose = () => this.#linkDead();
		transport.onmessage = (msg) => this.#handleNet(msg);

		// The host deals only once it knows what to call both players — see
		// `#settleNames`. Until then there is no game, which is what the lobby
		// screen covers. On a resume the game is already in hand.
		if (!carryMatch) this.state = null;
		if (transport.open) {
			this.#everOpen = true;
			this.#sayHello();
			this.#startHeart();
		}
	}

	/** Introduce ourselves, and bound how long we wait to hear back. */
	#sayHello(): void {
		const gen = this.#gen;
		this.#transport?.send({
			t: 'hello',
			proto: 1,
			peerId: this.identity.peerId,
			name: this.identity.name,
			...(this.#sid ? { sid: this.#sid } : {})
		});
		if (this.#helloTimer) clearTimeout(this.#helloTimer);
		this.#helloTimer = setTimeout(() => {
			// Nothing came back: the peer is on a build from before `hello` existed.
			if (gen === this.#gen && !this.namesSettled) this.#settleNames();
		}, HELLO_GRACE_MS);
	}

	/**
	 * A greeting arrived. On a first pairing it settles the names; in a match
	 * already under way it decides whether this is our opponent coming back.
	 */
	#onHello(hello: Hello): void {
		const mine = this.#sid;
		const resuming = this.started && !!this.state;

		if (resuming) {
			// Only the peer that was in this match may re-enter it. Anyone else
			// is someone who guessed a four-digit code, and must not be dealt a
			// new game over the top of the one in progress.
			if (!isResume(mine, hello.sid)) {
				this.#dropStranger();
				return;
			}
			this.peer = hello;
			this.#peerVerified = true;
			this.netPhase = 'live';
			// The whole state is its own resync, so one broadcast settles it.
			if (this.role === 'host') this.#broadcast();
			this.#backOnline();
			return;
		}

		this.peer = hello;
		// The guest adopts the host's name for this match.
		if (this.role === 'guest' && hello.sid) this.#sid = hello.sid;
		this.#settleNames();
	}

	/**
	 * Fix the two board names, and — on the host — deal the opening hand.
	 *
	 * Dealing here rather than in `#attach` is deliberate: `createGame` writes
	 * the players' names into the first log line, so a game created before the
	 * greeting arrives would be stamped "Host vs Guest" forever.
	 */
	#settleNames(): void {
		if (this.namesSettled) return;
		this.namesSettled = true;
		if (this.#helloTimer) {
			clearTimeout(this.#helloTimer);
			this.#helloTimer = null;
		}
		if (this.role !== 'host') return;

		const names = this.peer
			? settleNames(this.identity.name, this.peer)
			: settleNames(this.identity.name, null);
		this.state = createGame({ mode: '2p', names, takeRule: this.takeRule });
		this.#broadcast();
	}

	#handleNet(msg: NetMessage): void {
		this.#noteRx();
		switch (msg.t) {
			case 'state':
				if (this.role === 'guest') {
					this.state = migrateState(msg.state);
					this.#persistOnline();
				}
				break;
			case 'move':
				if (this.role === 'host' && this.state) {
					const next = hostApplyGuestMove(this.state, msg.move);
					if (next) {
						this.state = next;
						this.#broadcast();
					}
				}
				break;
			case 'nextHand':
				if (this.role === 'host') this.nextHand();
				break;
			case 'rematch':
				if (this.role === 'host') this.rematch();
				break;
			case 'bye':
				// They left on purpose; that is not a connection to repair, and
				// there is no match left to offer to go back to.
				this.peerLeft = true;
				this.netPhase = 'lost';
				this.#stopHeart();
				this.#held = null;
				if (browser) clearSession(localStorage);
				break;
			case 'hello': {
				const hello = readHello(msg);
				if (hello) this.#onHello(hello);
				break;
			}
			case 'ready':
				this.peerReady = true;
				break;
			case 'start':
				// The host has left the lobby; follow them to the board.
				if (this.role === 'guest') this.started = true;
				break;
			case 'partner':
				// Held for the lobby to save; the game store has no business
				// knowing where partner records live.
				if (typeof msg.token === 'string') this.peerToken = msg.token;
				break;
			case 'ping':
				this.#transport?.send({ t: 'pong', n: msg.n });
				break;
			case 'pong':
				// Proof that this peer knows the heartbeat, so from here on its
				// silence means something (see `liveness`).
				this.#pongSeen = true;
				break;
		}
	}

	/* ---- liveness ---- */

	/**
	 * Keep the heartbeat running: ping when the channel has gone quiet, and
	 * call it stale when a peer that does answer pings has stopped doing so.
	 * Giving up is the transport's decision, not this loop's.
	 */
	#startHeart(): void {
		this.#stopHeart();
		const gen = this.#gen;
		this.#lastRx = Date.now();
		const timer = setInterval(() => {
			if (gen !== this.#gen) {
				clearInterval(timer);
				return;
			}
			if (this.netPhase !== 'live' && this.netPhase !== 'stale') return;
			const { ping, stale, dead } = liveness(Date.now(), this.#lastRx, this.#pongSeen);
			// It reports before it sentences. Quiet, and the table says it is
			// reconnecting while nothing else changes. Quiet for twenty seconds
			// despite a `ping` every five, and we stop waiting on a channel ICE
			// still believes in and build another one — which is the only way
			// back from a phone whose browser was put in the background, and
			// costs no more than a reconnection if the peer was merely slow.
			if (stale && this.netPhase === 'live') this.netPhase = 'stale';
			if (dead) return this.#linkDead();
			if (ping) this.#transport?.send({ t: 'ping', n: ++this.#pingN });
		}, HEART_TICK_MS);
		this.#heart = timer;

		// Our own tab being suspended looks exactly like silence from the peer.
		// Start the clock again on the way back rather than blaming them.
		if (browser) {
			this.#onVisible = () => {
				if (document.visibilityState === 'visible') this.#lastRx = Date.now();
			};
			document.addEventListener('visibilitychange', this.#onVisible);
		}
	}

	#stopHeart(): void {
		if (this.#heart) {
			clearInterval(this.#heart);
			this.#heart = null;
		}
		if (this.#onVisible && browser) {
			document.removeEventListener('visibilitychange', this.#onVisible);
			this.#onVisible = null;
		}
	}

	/** Anything arriving at all is proof of life. */
	#noteRx(): void {
		this.#lastRx = Date.now();
		if (this.netPhase === 'stale') {
			this.netPhase = 'live';
			this.#transport?.live?.();
			this.#backOnline();
		}
	}

	/**
	 * The path is back. The host re-sends the state, because a broadcast may
	 * have been lost while it was down and a whole state is its own resync; the
	 * guest sends the move it was holding, if it is still that guest's turn.
	 */
	#backOnline(): void {
		this.netNotice = null;
		if (this.role === 'host') {
			this.#broadcast();
			return;
		}
		const held = this.#held;
		this.#held = null;
		if (held && this.state && activePlayer(this.state) === this.seat) {
			this.#transport?.send({ t: 'move', move: held });
		}
	}

	#broadcast(): void {
		this.#persistOnline();
		if (this.role === 'host' && this.#transport && this.state) {
			// `state` is a reactive proxy; snapshot it to a plain object first so
			// `redactFor`'s structuredClone (and the JSON sent over the wire) work.
			const plain = $state.snapshot(this.state) as GameState;
			this.#transport.send({ t: 'state', state: redactFor(plain, GUEST_SEAT) });
		}
	}

	/**
	 * Host: poll the room until the guest's answer arrives, then complete.
	 *
	 * The cadence comes from `answerPollDelay`, and a tab coming back to the
	 * foreground reads the room immediately rather than serving out whatever
	 * long delay it was given while nobody was looking.
	 */
	#pollForAnswer(room: Room, budgetMs: number): void {
		const gen = this.#gen;
		const start = Date.now();
		let timer: ReturnType<typeof setTimeout> | null = null;
		let onVisible: (() => void) | null = null;

		const done = () => {
			if (timer) clearTimeout(timer);
			timer = null;
			if (onVisible && browser) document.removeEventListener('visibilitychange', onVisible);
			onVisible = null;
		};

		const tick = async () => {
			if (gen !== this.#gen || this.connected) return done(); // cancelled or done
			const waited = Date.now() - start;
			if (waited > budgetMs) {
				// Nobody is watching this room any more, so stop it being found
				// — by a late joiner, or by the "has a partner opened a table?"
				// lookup, which would otherwise go on offering it.
				done();
				void closeRoom(room.code);
				this.#room = null;
				// A table nobody joined belongs to the pairing screen, which
				// shows `netError` beside its own buttons. A match whose player
				// never came back has a board on screen instead, and leaving it
				// under a "reconnecting" strip for ever says nothing and offers
				// nothing — so that one ends, in words, with a way out.
				if (this.started) return this.#giveUp('They did not come back in time.');
				this.netError = 'No one joined in time.';
				this.canRetry = true;
				return;
			}
			try {
				const answer = await fetchAnswer(room.code);
				if (gen !== this.#gen) return done();
				if (answer && this.#acceptAnswer) {
					done();
					await this.#acceptAnswer(answer);
					this.#watchConnect();
					return; // channel will open via onopen
				}
			} catch {
				/* transient network hiccup — keep polling */
			}
			timer = setTimeout(tick, answerPollDelay(waited, hiddenTab()));
		};

		if (browser) {
			onVisible = () => {
				if (document.visibilityState !== 'visible') return;
				if (timer) clearTimeout(timer);
				timer = setTimeout(tick, 0);
			};
			document.addEventListener('visibilitychange', onVisible);
		}
		timer = setTimeout(tick, answerPollDelay(0, hiddenTab()));
	}

	/**
	 * Watch a handshake that is under way. Two stages: a note that it is taking
	 * longer than usual, then a failure the player can act on — `canRetry` is
	 * what puts a working "Try again" in front of them instead of a dead end.
	 *
	 * Failure is not the end while the room is still ours: we put a fresh offer
	 * in it and wait again, whether a match was already running or the two have
	 * yet to meet. That is what rescues a handshake whose answer arrived but
	 * never connected — and, with a TURN server to hand, what gives the second
	 * attempt a route the first one did not have.
	 */
	#watchConnect(): void {
		const gen = this.#gen;
		const stillWaiting = () => gen === this.#gen && this.isOnline && !this.connected;
		setTimeout(() => {
			if (stillWaiting()) this.netNotice = 'Still trying to reach the other device…';
		}, SLOW_CONNECT_MS);
		setTimeout(() => {
			if (!stillWaiting()) return;
			if (this.#afterFailure('timeout') === 'rebuild') {
				void this.#rejoin();
				return;
			}
			this.#giveUp("Couldn't connect. Make sure both devices are online, then try again.");
		}, CONNECT_TIMEOUT_MS);
	}

	/* ---- picking the match up again ---- */

	/** Is the room still ours, still alive, and not tried too many times? */
	#roomStillOurs(): boolean {
		return (
			!!this.#room &&
			this.#rejoinTries < MAX_REJOIN_TRIES &&
			Date.now() < this.#room.expiresAt
		);
	}

	/** Is a match under way — dealt, in hand, and with an id to prove it by? */
	#hasMatch(): boolean {
		return !!this.#sid && !!this.state && this.started;
	}

	/** Is there a match to carry over into a second connection? */
	#canRejoin(): boolean {
		return this.#roomStillOurs() && this.#hasMatch();
	}

	/**
	 * Is a connection that has stopped working worth replacing? The rule is in
	 * `net/resume.ts`, where it can be read and tested on its own; this only
	 * reads the store's side of it.
	 */
	#afterFailure(trigger: 'closed' | 'timeout'): 'rebuild' | 'stop' {
		return afterFailure(trigger, {
			peerLeft: this.peerLeft,
			roomAlive: this.#roomStillOurs(),
			hasMatch: this.#hasMatch(),
			role: this.role
		});
	}

	/**
	 * Build a second connection for the same match, through the room the two
	 * of them already share. The host publishes a fresh offer there; the guest
	 * watches for it. Neither side touches the game state — the `sid` in the
	 * greeting is what tells the other end this is the same match, and the
	 * host's first broadcast afterwards is the resync.
	 */
	async #rejoin(): Promise<void> {
		const room = this.#room;
		if (!room) return this.#giveUp('That game has closed.');
		const carryMatch = this.started && !!this.state && !!this.#sid;

		this.#rejoinTries++;
		this.#gen++; // nothing from the connection that died may land after this
		const gen = this.#gen;
		this.netPhase = 'rejoining';
		this.netNotice = carryMatch
			? 'Reconnecting to the other device…'
			: this.#everOpen
				? 'Waiting for them to come back…'
				: 'Trying another route to the other device…';
		this.#dropTransport();

		try {
			const servers = await iceServers();
			if (gen !== this.#gen) return;

			if (this.role === 'host') {
				// A connection that never opened in the first place has nothing
				// to suggest the direct route will work this time; a relay is
				// the one thing that gets through a NAT that refuses to be
				// traversed. Only worth asking for when there is a relay to use.
				const relay = !this.#everOpen && hasRelay(servers);
				const { transport, offerCode } = await createHost(servers, relay);
				if (gen !== this.#gen) return transport.close();
				this.#acceptAnswer = (code) => transport.accept(code);
				this.#attach('host', transport, { carryMatch, rebuild: true });
				const next = await reoffer(room.code, offerCode);
				if (gen !== this.#gen) return;
				this.#room = next;
				// `next` carries the room's new expiry: publishing an offer into
				// it is what told the server someone is still waiting there.
				this.#pollForAnswer(next, next.expiresAt - Date.now());
			} else {
				this.#watchForNewOffer(gen, servers, room, carryMatch);
			}
		} catch {
			this.#giveUp('Could not reach the other device.');
		}
	}

	/**
	 * Guest half of a rebuild: wait for the host to put a new offer in the room
	 * — a higher `rev` in the same room — and answer that.
	 */
	#watchForNewOffer(
		gen: number,
		servers: RTCIceServer[],
		known: Room,
		carryMatch: boolean
	): void {
		const start = Date.now();
		let deadline = known.expiresAt;
		let timer: ReturnType<typeof setTimeout> | null = null;
		let onVisible: (() => void) | null = null;

		const done = () => {
			if (timer) clearTimeout(timer);
			timer = null;
			if (onVisible && browser) document.removeEventListener('visibilitychange', onVisible);
			onVisible = null;
		};

		const tick = async () => {
			if (gen !== this.#gen || this.connected) return done();
			if (Date.now() > deadline) {
				done();
				return this.#giveUp('That game has closed.');
			}
			try {
				const room = await fetchRoom(known.code);
				if (gen !== this.#gen) return done();
				if (!room) {
					done();
					return this.#giveUp('That game has closed.');
				}
				// The host re-offering is what extends the room, so take its
				// word for how long there is left rather than our own copy.
				if (room.createdAt === known.createdAt) deadline = room.expiresAt;
				// The same room (codes get recycled) with an offer we have not
				// answered yet: that is the host coming back for us.
				if (room.offer && room.rev > known.rev && room.createdAt === known.createdAt) {
					done();
					const { transport, answerCode } = await createGuest(room.offer, servers);
					if (gen !== this.#gen) return transport.close();
					this.#room = {
						code: known.code,
						createdAt: room.createdAt,
						expiresAt: room.expiresAt,
						rev: room.rev
					};
					this.#attach('guest', transport, { carryMatch, rebuild: true });
					await postAnswer(known.code, answerCode);
					this.#watchConnect();
					return;
				}
			} catch {
				/* transient network hiccup — keep watching */
			}
			timer = setTimeout(tick, answerPollDelay(Date.now() - start, hiddenTab()));
		};

		// Coming back to the app is the moment this matters most: the player is
		// looking at the screen, and the host's new offer may have been waiting
		// in the room the whole time the phone was away.
		if (browser) {
			onVisible = () => {
				if (document.visibilityState !== 'visible') return;
				if (timer) clearTimeout(timer);
				timer = setTimeout(tick, 0);
			};
			document.addEventListener('visibilitychange', onVisible);
		}
		void tick();
	}

	/**
	 * Someone answered our room who is not the player we were with. Drop them
	 * and put a fresh offer up — dealing a new game here would throw away a
	 * match in progress on the say-so of whoever guessed four digits.
	 */
	#dropStranger(): void {
		this.#dropTransport();
		if (this.#canRejoin()) void this.#rejoin();
		else this.#giveUp('Lost touch with the other player.');
	}

	/** Close the current transport without telling anyone: it is already gone. */
	#dropTransport(): void {
		const transport = this.#transport;
		this.#transport = null;
		this.#acceptAnswer = null;
		this.#stopHeart();
		if (!transport) return;
		transport.onmessage = null;
		transport.onopen = null;
		transport.onclose = null;
		transport.onstale = null;
		transport.onlive = null;
		try {
			transport.close();
		} catch {
			/* already gone */
		}
	}

	/**
	 * This connection has stopped working, however we found out: ICE reported
	 * it, the data channel closed, or it went quiet for so long that the
	 * heartbeat stopped believing in it. The three are the same event as far
	 * as what to do next goes, and `afterFailure` decides that in one place.
	 */
	#linkDead(): void {
		this.#stopHeart();
		if (this.#afterFailure('closed') === 'rebuild') {
			void this.#rejoin();
			return;
		}
		this.#dropTransport();
		this.#endSession();
	}

	/**
	 * This connection is over and nothing is being built in its place. The
	 * table stays on screen; what is dropped is the move nobody can deliver.
	 */
	#endSession(): void {
		this.#held = null;
		this.netPhase = 'lost';
	}

	/** No way back: say so once, and stop trying. */
	#giveUp(message: string): void {
		this.#dropTransport();
		this.netPhase = 'lost';
		this.netNotice = null;
		this.netError = message;
		this.canRetry = true;
	}

	/**
	 * Keep the match where a reload can find it. Only once it has actually
	 * started and has a room behind it: without the room there is no way back,
	 * so there would be nothing to offer.
	 */
	#persistOnline(): void {
		if (!browser || !this.state || !this.started) return;
		if (!this.#room || !this.#sid || !this.role) return;
		saveSession(localStorage, {
			sid: this.#sid,
			role: this.role,
			seat: this.seat,
			code: this.#room.code,
			roomAt: this.#room.createdAt,
			roomUntil: this.#room.expiresAt,
			rev: this.#room.rev,
			state: $state.snapshot(this.state) as GameState,
			peerId: this.peer?.peerId ?? '',
			peerName: this.peer?.name ?? this.state.players[this.seat === 0 ? 1 : 0].name,
			updatedAt: Date.now()
		});
	}

	#resetOnline(): void {
		if (this.#transport) {
			try {
				this.#transport.send({ t: 'bye' });
			} catch {
				/* channel may already be gone */
			}
			this.#transport.close();
			this.#transport = null;
		}
		if (this.#helloTimer) {
			clearTimeout(this.#helloTimer);
			this.#helloTimer = null;
		}
		this.#stopHeart();
		this.#held = null;
		this.#pongSeen = false;
		this.#acceptAnswer = null;
		// Leaving on purpose: give the room up rather than leaving a table
		// nobody is at, and forget the match so nothing offers to resume it.
		if (this.role === 'host' && this.#room) void closeRoom(this.#room.code);
		if (browser) clearSession(localStorage);
		this.#sid = null;
		this.#room = null;
		this.#peerVerified = false;
		this.#everOpen = false;
		this.#rejoinTries = 0;
		this.role = null;
		this.netPhase = 'offline';
		this.netError = null;
		this.netNotice = null;
		this.canRetry = false;
		this.peerLeft = false;
		this.peer = null;
		this.namesSettled = false;
		this.peerReady = false;
		this.started = false;
		this.peerToken = null;
	}

	#scheduleAI(): void {
		this.#cancelAI();
		if (!this.awaitingAI) {
			this.thinking = false;
			return;
		}
		this.thinking = true;
		const gen = this.#gen;
		this.#timer = setTimeout(() => {
			if (gen !== this.#gen || !this.state) return;
			this.state = applyMove(this.state, chooseMove(this.state));
			this.#persist();
			this.#scheduleAI(); // keep going while it's still the AI's turn
		}, AI_DELAY);
	}

	#cancelAI(): void {
		if (this.#timer) {
			clearTimeout(this.#timer);
			this.#timer = null;
		}
		this.thinking = false;
	}

	#persist(): void {
		if (!browser || !this.state || this.isOnline) return;
		try {
			localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
		} catch {
			/* storage full / unavailable — non-fatal */
		}
	}
}

/** Is this tab in the background right now? Nobody is watching if so. */
function hiddenTab(): boolean {
	return browser && document.visibilityState === 'hidden';
}

/**
 * Backfill match fields on a state that may predate multi-hand matches
 * (an older localStorage save, or a peer running an older build), so the UI
 * never reads an undefined `matchScores`.
 */
function migrateState(s: GameState): GameState {
	if (typeof s.matchTarget !== 'number') s.matchTarget = 3000;
	if (!Array.isArray(s.matchScores)) s.matchScores = [0, 0];
	if (typeof s.hand !== 'number') s.hand = 1;
	if (s.matchWinner === undefined) s.matchWinner = null;
	if (s.lastDiscard === undefined) s.lastDiscard = null;
	// A save or a peer from before the rule was a choice was played with taking
	// switched on, so that is the rule it keeps.
	if (s.takeRule !== 'none' && s.takeRule !== 'any') s.takeRule = 'any';
	for (const p of s.players) if (p.skipsDraw === undefined) p.skipsDraw = false;
	return s;
}

export const game = new GameStore();

/** A match this device can still go back to, if there is one. */
export function savedOnlineSession(): SavedSession | null {
	return browser ? loadSession(localStorage) : null;
}

/** Is there a saved, still-in-progress offline hand to continue? */
export function hasSavedGame(): boolean {
	if (!browser) return false;
	const raw = localStorage.getItem(STORAGE_KEY);
	if (!raw) return false;
	try {
		const s = JSON.parse(raw) as GameState;
		return s.phase !== 'gameOver';
	} catch {
		return false;
	}
}
