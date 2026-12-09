import type { Card, Hazard, Safety } from './cards';

export type PlayerIndex = 0 | 1;

export interface PlayerState {
	id: PlayerIndex;
	name: string;
	isAI: boolean;
	hand: Card[];
	/** Played mileage cards (sum = distance travelled). */
	distance: Card[];
	/** Battle stack: roll / stop / blocking-hazards / their remedies. Top = last. */
	battle: Card[];
	/** Speed stack: speedLimit / endOfLimit. Top = last. */
	speed: Card[];
	/** Revealed safety cards. */
	safeties: Safety[];
	/** Number of Coups Fourrés achieved (each worth +300). */
	coupsFourres: number;
	/** How many 200-mile cards played (max 2 per player). */
	twoHundredsPlayed: number;
	/**
	 * Scavenger mode: this player took the top of the discard pile and owes a draw for it,
	 * so their next turn starts without one. Cleared as soon as it is paid.
	 */
	skipsDraw: boolean;
}

export type Phase = 'play' | 'coupFourre' | 'gameOver';

/**
 * How much of the discard pile a player may claim.
 *
 * - `'none'` — **Classic rules**, the original card game: a discarded card is
 *   out of play.
 * - `'any'` — **Scavenger** mode: the top card of the pile may be claimed,
 *   hazards included and whoever discarded it, so long as the claimer can
 *   legally play it the moment they take it (taking *is* playing it, straight
 *   off the pile — see `takeableDiscard`).
 *
 * The values name the mechanic, not the mode: "Scavenger" is what the player
 * is shown, and it has been renamed once already, so keeping the two apart
 * means the next rename touches only the UI strings. `'none'` in particular
 * must keep its spelling — a peer on an older build reads this field, and any
 * value it does not recognise it treats as taking being *on*.
 *
 * Set by whoever starts the game, before the deal, and fixed for the whole
 * match. It is part of `GameState` so an online guest learns it from the
 * host's broadcast rather than being told separately.
 */
export type TakeRule = 'none' | 'any';

/** Who made the most recent discard. Kept only for peers on an older build. */
export interface LastDiscard {
	by: PlayerIndex;
	cardId: string;
}

/** A hazard awaiting a Coup Fourré decision from its target. */
export interface PendingHazard {
	hazard: Hazard;
	card: Card;
	by: PlayerIndex;
	target: PlayerIndex;
}

export interface LogEntry {
	text: string;
	player?: PlayerIndex;
	kind?: 'play' | 'attack' | 'remedy' | 'safety' | 'coupFourre' | 'win' | 'discard' | 'info';
}

export interface GameState {
	mode: '1p' | '2p';
	/** Which discard-taking rule this match is played under. */
	takeRule: TakeRule;
	seed: number;
	players: [PlayerState, PlayerState];
	current: PlayerIndex;
	drawPile: Card[];
	discardPile: Card[];
	phase: Phase;
	pending: PendingHazard | null;
	/**
	 * The most recent *discard*. Nothing in this build reads it any more: taking
	 * is decided by the top of `discardPile` alone (see `takeableDiscard`), with
	 * no test of who put it there.
	 *
	 * It is still written, for one reason — a peer on the build before Scavenger
	 * mode *does* read it, and would offer its player no take at all without it.
	 * That older peer then plays by the narrower rule it knows, which only ever
	 * asks for takes this build also allows. Drop the field once those peers are
	 * gone.
	 */
	lastDiscard: LastDiscard | null;
	winner: PlayerIndex | null;
	/** Turn number at which the draw pile first emptied (null = still cards left). */
	deckExhaustedAt: number | null;
	turn: number;
	log: LogEntry[];

	/* ---- match (multiple hands to `matchTarget` points) ---- */
	/** Points needed to win the whole match. */
	matchTarget: number;
	/** Running match totals, carried across hands. */
	matchScores: [number, number];
	/** 1-based hand (deal) number within the match. */
	hand: number;
	/** Set once a player reaches `matchTarget` after a hand — the match is over. */
	matchWinner: PlayerIndex | null;
}

export type Move =
	| { type: 'play'; cardId: string; target?: PlayerIndex }
	| { type: 'discard'; cardId: string }
	/** Scavenger mode: take the top of the discard pile, at the cost of next turn's draw. */
	| { type: 'takeDiscard'; cardId: string }
	| { type: 'coupFourre'; cardId: string }
	| { type: 'declineCoupFourre' };

export const other = (p: PlayerIndex): PlayerIndex => (p === 0 ? 1 : 0);
