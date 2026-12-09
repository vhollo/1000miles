import { describe, it, expect } from 'vitest';
import {
	buildDeck,
	type Card,
	type DistanceValue,
	type Hazard,
	type Remedy,
	type Safety
} from './cards';
import {
	canAttackWith,
	canPlayDistance,
	canPlayRemedy,
	isRolling,
	isSpeedLimited,
	totalMiles
} from './rules';
import {
	activePlayer,
	applyMove,
	createGame,
	legalMoves,
	nextHand,
	takeableDiscard
} from './engine';
import type { GameState, PlayerState } from './state';
import { computeScore } from './scoring';

/* ---- tiny card + state builders --------------------------------------- */

const D = (value: DistanceValue, i = 0): Card => ({ id: `d${value}-${i}`, kind: 'distance', value });
const RM = (remedy: Remedy, i = 0): Card => ({ id: `rm-${remedy}-${i}`, kind: 'remedy', remedy });
const HZ = (hazard: Hazard, i = 0): Card => ({ id: `hz-${hazard}-${i}`, kind: 'hazard', hazard });
const SF = (safety: Safety): Card => ({ id: `sf-${safety}`, kind: 'safety', safety });

function player(p: Partial<PlayerState> & { id: 0 | 1 }): PlayerState {
	return {
		name: p.id === 0 ? 'P0' : 'P1',
		isAI: false,
		hand: [],
		distance: [],
		battle: [],
		speed: [],
		safeties: [],
		coupsFourres: 0,
		twoHundredsPlayed: 0,
		skipsDraw: false,
		...p
	};
}

/** distance cards summing to `total` (multiples of 25). */
function miles(total: number): Card[] {
	const out: Card[] = [];
	let remaining = total;
	let i = 0;
	for (const v of [200, 100, 75, 50, 25] as DistanceValue[]) {
		while (remaining >= v) {
			out.push(D(v, i++));
			remaining -= v;
		}
	}
	return out;
}

/**
 * A hand-built state. `takeRule` defaults to `'any'` — Scavenger — because
 * most of what is asserted here is about taking the discard; the cases for the
 * original rule pass `takeRule: 'none'` themselves. The app's own default is
 * the opposite (`DEFAULT_TAKE_RULE`), and `createGame` is asserted separately.
 */
function state(p0: PlayerState, p1: PlayerState, over: Partial<GameState> = {}): GameState {
	return {
		mode: '2p',
		takeRule: 'any',
		seed: 1,
		players: [p0, p1],
		current: 0,
		drawPile: [],
		discardPile: [],
		phase: 'play',
		pending: null,
		lastDiscard: null,
		winner: null,
		deckExhaustedAt: null,
		turn: 1,
		log: [],
		matchTarget: 3000,
		matchScores: [0, 0],
		hand: 1,
		matchWinner: null,
		...over
	};
}

/* ---- deck ------------------------------------------------------------- */

describe('deck', () => {
	it('has exactly 106 cards in the right proportions', () => {
		const deck = buildDeck();
		expect(deck.length).toBe(106);

		const count = (pred: (c: Card) => boolean) => deck.filter(pred).length;
		expect(count((c) => c.kind === 'distance')).toBe(46);
		expect(count((c) => c.kind === 'hazard')).toBe(18);
		expect(count((c) => c.kind === 'remedy')).toBe(38);
		expect(count((c) => c.kind === 'safety')).toBe(4);

		expect(count((c) => c.kind === 'distance' && c.value === 200)).toBe(4);
		expect(count((c) => c.kind === 'remedy' && c.remedy === 'roll')).toBe(14);
		expect(count((c) => c.kind === 'hazard' && c.hazard === 'stop')).toBe(5);

		// unique ids
		expect(new Set(deck.map((c) => c.id)).size).toBe(106);
	});
});

/* ---- dealing ---------------------------------------------------------- */

describe('createGame', () => {
	it('deals 6 each and draws the first player up to 7', () => {
		const g = createGame({ mode: '1p', seed: 42 });
		expect(g.players[0].hand.length).toBe(7); // current player has drawn
		expect(g.players[1].hand.length).toBe(6);
		expect(g.drawPile.length).toBe(106 - 12 - 1);
		expect(g.players[1].isAI).toBe(true);
		expect(g.phase).toBe('play');
	});

	it('is deterministic for a given seed', () => {
		const a = createGame({ mode: '2p', seed: 7 });
		const b = createGame({ mode: '2p', seed: 7 });
		expect(a.players[0].hand.map((c) => c.id)).toEqual(b.players[0].hand.map((c) => c.id));
	});
});

/* ---- rolling / movement ----------------------------------------------- */

describe('rolling & distance', () => {
	it('cannot move without a green light', () => {
		const p = player({ id: 0 });
		expect(isRolling(p)).toBe(false);
		expect(canPlayDistance(p, 100)).toBe(false);
	});

	it('rolls after a Roll card', () => {
		const p = player({ id: 0, battle: [RM('roll')] });
		expect(isRolling(p)).toBe(true);
		expect(canPlayDistance(p, 100)).toBe(true);
	});

	it('Right of Way is a permanent green light', () => {
		const p = player({ id: 0, safeties: ['rightOfWay'] });
		expect(isRolling(p)).toBe(true);
	});

	it('must land on exactly 1000', () => {
		const p = player({ id: 0, battle: [RM('roll')], distance: miles(975) });
		expect(canPlayDistance(p, 50)).toBe(false); // would be 1025
		expect(canPlayDistance(p, 25)).toBe(true); // exactly 1000
	});

	it('allows at most two 200-mile cards', () => {
		const p = player({ id: 0, battle: [RM('roll')], twoHundredsPlayed: 2 });
		expect(canPlayDistance(p, 200)).toBe(false);
		expect(canPlayDistance(p, 100)).toBe(true);
	});

	it('Speed Limit restricts to 25/50', () => {
		const p = player({ id: 0, battle: [RM('roll')], speed: [HZ('speedLimit')] });
		expect(isSpeedLimited(p)).toBe(true);
		expect(canPlayDistance(p, 75)).toBe(false);
		expect(canPlayDistance(p, 50)).toBe(true);
	});

	it('Right of Way ignores Speed Limit', () => {
		const p = player({
			id: 0,
			battle: [RM('roll')],
			speed: [HZ('speedLimit')],
			safeties: ['rightOfWay']
		});
		expect(isSpeedLimited(p)).toBe(false);
		expect(canPlayDistance(p, 200)).toBe(true);
	});
});

/* ---- remedies --------------------------------------------------------- */

describe('remedies', () => {
	it('repairs only clears an accident', () => {
		expect(canPlayRemedy(player({ id: 0, battle: [HZ('accident')] }), 'repairs')).toBe(true);
		expect(canPlayRemedy(player({ id: 0, battle: [HZ('flatTire')] }), 'repairs')).toBe(false);
	});

	it('roll is the initial green light and clears a stop', () => {
		expect(canPlayRemedy(player({ id: 0 }), 'roll')).toBe(true);
		expect(canPlayRemedy(player({ id: 0, battle: [HZ('stop')] }), 'roll')).toBe(true);
		expect(canPlayRemedy(player({ id: 0, battle: [RM('roll')] }), 'roll')).toBe(false);
	});
});

/* ---- attacks ---------------------------------------------------------- */

describe('attacks', () => {
	it('can only hit a rolling, unprotected opponent', () => {
		expect(canAttackWith(player({ id: 1, battle: [RM('roll')] }), 'accident')).toBe(true);
		expect(canAttackWith(player({ id: 1 }), 'accident')).toBe(false); // not rolling
		expect(canAttackWith(player({ id: 1, battle: [RM('roll')], safeties: ['drivingAce'] }), 'accident')).toBe(false);
	});

	it('speed limit can hit a stopped opponent but not twice', () => {
		expect(canAttackWith(player({ id: 1 }), 'speedLimit')).toBe(true);
		expect(canAttackWith(player({ id: 1, speed: [HZ('speedLimit')] }), 'speedLimit')).toBe(false);
	});
});

/* ---- applyMove integration -------------------------------------------- */

describe('applyMove', () => {
	it('reaching 1000 wins the hand', () => {
		const p0 = player({ id: 0, battle: [RM('roll')], distance: miles(975), hand: [D(25)] });
		const p1 = player({ id: 1 });
		const next = applyMove(state(p0, p1), { type: 'play', cardId: 'd25-0' });
		expect(totalMiles(next.players[0])).toBe(1000);
		expect(next.winner).toBe(0);
		expect(next.phase).toBe('gameOver');
	});

	it('an illegal play is a no-op', () => {
		const p0 = player({ id: 0, hand: [D(100)] }); // not rolling
		const before = state(p0, player({ id: 1 }));
		const after = applyMove(before, { type: 'play', cardId: 'd100-0' });
		expect(after.players[0].hand.length).toBe(1);
		expect(after.players[0].distance.length).toBe(0);
	});

	it('a hazard is blocked by an existing safety (no window)', () => {
		const p0 = player({ id: 0, hand: [HZ('accident')] });
		const p1 = player({ id: 1, battle: [RM('roll')], safeties: ['drivingAce'] });
		const after = applyMove(state(p0, p1), { type: 'play', cardId: 'hz-accident-0', target: 1 });
		expect(after.phase).toBe('play');
		expect(after.players[0].hand.length).toBe(1); // attack rejected
	});
});

/* ---- coup fourré ------------------------------------------------------ */

describe('coup fourré', () => {
	function setup() {
		const p0 = player({ id: 0, hand: [HZ('accident')] });
		const p1 = player({ id: 1, battle: [RM('roll')], hand: [SF('drivingAce'), D(100)] });
		// give a draw pile so the defender can draw a replacement + start their turn
		return applyMove(state(p0, p1, { drawPile: [D(50, 9), D(25, 9)] }), {
			type: 'play',
			cardId: 'hz-accident-0',
			target: 1
		});
	}

	it('opens a window when the target holds the matching safety', () => {
		const g = setup();
		expect(g.phase).toBe('coupFourre');
		expect(g.pending?.hazard).toBe('accident');
		const moves = legalMoves(g);
		expect(moves.some((m) => m.type === 'coupFourre')).toBe(true);
		expect(moves.some((m) => m.type === 'declineCoupFourre')).toBe(true);
	});

	it('playing the safety scores +300 and steals the turn', () => {
		const g = applyMove(setup(), { type: 'coupFourre', cardId: 'sf-drivingAce' });
		expect(g.phase).toBe('play');
		expect(g.current).toBe(1);
		expect(g.players[1].coupsFourres).toBe(1);
		expect(g.players[1].safeties).toContain('drivingAce');
		// the nullified accident is in the discard, not on the defender
		expect(g.players[1].battle.some((c) => c.kind === 'hazard')).toBe(false);
		expect(g.discardPile.some((c) => c.kind === 'hazard' && c.hazard === 'accident')).toBe(true);
	});

	it('declining lets the hazard land and ends the attacker turn', () => {
		const g = applyMove(setup(), { type: 'declineCoupFourre' });
		expect(g.phase).toBe('play');
		expect(g.current).toBe(1);
		expect(g.players[1].battle.at(-1)).toMatchObject({ hazard: 'accident' });
	});
});

/* ---- scoring ---------------------------------------------------------- */

describe('scoring', () => {
	it('awards completion bonuses to the winner', () => {
		// 2×200 + 6×100 = 1000, using the max two 200s (so NOT a safe trip)
		const p0 = player({
			id: 0,
			distance: [D(200, 1), D(200, 2), D(100, 1), D(100, 2), D(100, 3), D(100, 4), D(100, 5), D(100, 6)],
			twoHundredsPlayed: 2,
			safeties: ['drivingAce', 'extraTank', 'punctureProof', 'rightOfWay'],
			coupsFourres: 1
		});
		const p1 = player({ id: 1 }); // 0 miles -> shutout
		const s = state(p0, p1, { winner: 0, phase: 'gameOver' });
		const b = computeScore(s, 0);
		const labels = b.lines.map((l) => l.label);
		expect(labels).toContain('Trip Completed');
		expect(labels).toContain('All 4 Safeties');
		expect(labels).toContain('Shutout');
		expect(labels).not.toContain('Safe Trip (no 200s)'); // two 200s used
		// 1000(dist) + 400(4 safeties) + 300(all four) + 300(coup) + 400(trip) + 500(shutout)
		expect(b.total).toBe(1000 + 400 + 300 + 300 + 400 + 500);
	});

	it('safe trip bonus when no 200s used', () => {
		const p0 = player({ id: 0, distance: miles(900), twoHundredsPlayed: 0 });
		// force a no-200 distance set
		p0.distance = [D(100, 1), D(100, 2), D(100, 3), D(100, 4), D(100, 5), D(100, 6), D(100, 7), D(100, 8), D(100, 9), D(100, 10)];
		const s = state(p0, player({ id: 1, distance: miles(75) }), { winner: 0, phase: 'gameOver' });
		const b = computeScore(s, 0);
		expect(b.lines.map((l) => l.label)).toContain('Safe Trip (no 200s)');
	});
});

/* ---- match (multiple hands to 3000) ----------------------------------- */

describe('match', () => {
	it('starts a 3000-point match at hand 1, scores 0-0', () => {
		const g = createGame({ mode: '2p', seed: 1 });
		expect(g.matchTarget).toBe(3000);
		expect(g.matchScores).toEqual([0, 0]);
		expect(g.hand).toBe(1);
		expect(g.matchWinner).toBeNull();
	});

	it('tallies the hand into the running total when a hand ends', () => {
		const p0 = player({ id: 0, battle: [RM('roll')], distance: miles(975), hand: [D(25)] });
		const after = applyMove(state(p0, player({ id: 1 })), { type: 'play', cardId: 'd25-0' });
		expect(after.phase).toBe('gameOver');
		expect(after.matchScores[0]).toBe(computeScore(after, 0).total);
		expect(after.matchScores[1]).toBe(computeScore(after, 1).total);
		expect(after.matchWinner).toBeNull(); // a single hand can't reach 3000 here? assert below target
		expect(after.matchScores[0]).toBeLessThan(3000);
	});

	it('declares a match winner once a player crosses the target', () => {
		const p0 = player({ id: 0, battle: [RM('roll')], distance: miles(975), hand: [D(25)] });
		const before = state(p0, player({ id: 1 }), { matchScores: [2900, 100] });
		const after = applyMove(before, { type: 'play', cardId: 'd25-0' });
		expect(after.matchScores[0]).toBeGreaterThanOrEqual(3000);
		expect(after.matchWinner).toBe(0);
	});

	it('nextHand carries totals over, increments hand, and re-deals', () => {
		const done = state(player({ id: 0 }), player({ id: 1 }), {
			phase: 'gameOver',
			winner: 0,
			matchScores: [1400, 600],
			hand: 2
		});
		const fresh = nextHand(done);
		expect(fresh.matchScores).toEqual([1400, 600]); // preserved
		expect(fresh.hand).toBe(3);
		expect(fresh.matchWinner).toBeNull();
		expect(fresh.phase).toBe('play');
		expect(fresh.players[0].distance).toEqual([]);
		expect(fresh.players[0].safeties).toEqual([]);
		// dealt a fresh hand: 6 each + the starter drew to 7
		const handSizes = [fresh.players[0].hand.length, fresh.players[1].hand.length].sort();
		expect(handSizes).toEqual([6, 7]);
		expect(fresh.drawPile.length).toBe(106 - 12 - 1);
	});
});

/* ---- Scavenger mode: taking the top of the discard pile ----------------- */

describe('discard take (Scavenger mode)', () => {
	/** P1 has just discarded `card`; it is now P0's turn, with a live draw pile. */
	function afterOpponentDiscard(card: Card, p0: PlayerState, over: Partial<GameState> = {}) {
		return state(p0, player({ id: 1 }), {
			current: 0,
			drawPile: [D(75, 8), D(100, 9)],
			discardPile: [card],
			lastDiscard: { by: 1, cardId: card.id },
			...over
		});
	}

	it('offers the play for a remedy the player needs', () => {
		const s = afterOpponentDiscard(RM('gasoline'), player({ id: 0, battle: [HZ('outOfGas')] }));
		expect(takeableDiscard(s)?.id).toBe('rm-gasoline-0');
		expect(legalMoves(s)).toContainEqual({ type: 'takeDiscard', cardId: 'rm-gasoline-0' });
	});

	it('plays the card straight off the pile and ends the turn', () => {
		const s = afterOpponentDiscard(RM('gasoline'), player({ id: 0, battle: [HZ('outOfGas')] }));
		const before = s.players[0].hand.length;
		const next = applyMove(s, { type: 'takeDiscard', cardId: 'rm-gasoline-0' });

		expect(next.players[0].battle.at(-1)).toEqual(RM('gasoline')); // it was played
		expect(next.players[0].hand.length).toBe(before); // nothing left our hand
		expect(next.players[0].hand.map((c) => c.id)).not.toContain('rm-gasoline-0');
		expect(next.discardPile).toEqual([]);
		expect(next.players[0].skipsDraw).toBe(true); // paid next turn
		expect(next.current).toBe(1); // that was our move
	});

	it('drives the miles of a claimed distance card', () => {
		const s = afterOpponentDiscard(
			D(75, 4),
			player({ id: 0, battle: [RM('roll')], distance: miles(100) })
		);
		const next = applyMove(s, { type: 'takeDiscard', cardId: 'd75-4' });
		expect(totalMiles(next.players[0])).toBe(175);
		expect(next.players[0].distance.map((c) => c.id)).toContain('d75-4');
		expect(next.current).toBe(1);
	});

	it('pays the debt by skipping the next turn draw, exactly once', () => {
		const s = afterOpponentDiscard(
			RM('gasoline'),
			player({ id: 0, hand: [D(25)], battle: [HZ('outOfGas')] }),
			{ drawPile: miles(500) } // plenty of deck to draw from
		);
		const took = applyMove(s, { type: 'takeDiscard', cardId: 'rm-gasoline-0' });
		const deck = took.drawPile.length + 1; // P1 already drew on the turn we handed over
		expect(took.current).toBe(1);
		expect(took.drawPile.length).toBe(deck - 1); // P1 drew normally

		const back = applyMove(took, { type: 'discard', cardId: took.players[1].hand[0].id });
		expect(back.current).toBe(0);
		expect(back.drawPile.length).toBe(deck - 1); // …but we did not
		expect(back.players[0].skipsDraw).toBe(false); // debt settled

		// the turn after that we draw again as usual
		const after = applyMove(back, { type: 'discard', cardId: back.players[0].hand[0].id });
		const round = applyMove(after, { type: 'discard', cardId: after.players[1].hand[0].id });
		expect(round.drawPile.length).toBe(deck - 3); // P1, then us again
	});

	it('still works with the deck spent — and then costs nothing', () => {
		const s = afterOpponentDiscard(RM('gasoline'), player({ id: 0, battle: [HZ('outOfGas')] }), {
			drawPile: []
		});
		expect(takeableDiscard(s)?.id).toBe('rm-gasoline-0');

		const next = applyMove(s, { type: 'takeDiscard', cardId: 'rm-gasoline-0' });
		expect(next.players[0].battle.at(-1)).toEqual(RM('gasoline'));
		expect(next.players[0].skipsDraw).toBe(false); // no draw left to forfeit
	});

	it('does not skip an empty-handed player who could take the discard', () => {
		// Deck spent and P1 holds nothing — but P0 is about to throw away the very
		// Gasoline that gets them moving again. Without the rule P1 would be
		// skipped and the hand would end.
		const s = state(
			player({ id: 0, hand: [RM('gasoline')] }),
			player({ id: 1, hand: [], battle: [HZ('outOfGas')] }),
			{ current: 0, drawPile: [] }
		);
		const next = applyMove(s, { type: 'discard', cardId: 'rm-gasoline-0' });

		expect(next.phase).toBe('play'); // the hand did not end
		expect(next.current).toBe(1);
		expect(takeableDiscard(next)?.id).toBe('rm-gasoline-0');
		expect(legalMoves(next)).toEqual([{ type: 'takeDiscard', cardId: 'rm-gasoline-0' }]);

		const took = applyMove(next, { type: 'takeDiscard', cardId: 'rm-gasoline-0' });
		expect(took.players[1].battle.at(-1)).toEqual(RM('gasoline')); // played outright
		expect(took.players[1].hand).toEqual([]);
	});

	it('has nothing left to offer once the last card is claimed', () => {
		// Only because the pile is now empty — a claim with a card underneath
		// uncovers that one instead, which the test above covers.
		const s = afterOpponentDiscard(RM('gasoline'), player({ id: 0, battle: [HZ('outOfGas')] }));
		const once = applyMove(s, { type: 'takeDiscard', cardId: 'rm-gasoline-0' });
		expect(once.discardPile).toEqual([]);
		expect(takeableDiscard(once)).toBeNull();
	});

	it('refuses a card the player cannot legally use', () => {
		// Out of Gas on the table — a Spare Tire is the wrong remedy.
		const s = afterOpponentDiscard(RM('spareTire'), player({ id: 0, battle: [HZ('outOfGas')] }));
		expect(takeableDiscard(s)).toBeNull();
		expect(applyMove(s, { type: 'takeDiscard', cardId: 'rm-spareTire-0' }).discardPile).toHaveLength(
			1
		);
	});

	/** P1 has thrown away a Stop, and P1 is rolling — so it can be fired back. */
	function discardedStop(over: Partial<GameState> = {}) {
		const s = afterOpponentDiscard(HZ('stop'), player({ id: 0, battle: [RM('roll')] }), over);
		s.players[1] = player({ id: 1, battle: [RM('roll')] });
		return s;
	}

	it('offers a discarded hazard as ammunition, against a hittable opponent', () => {
		const s = discardedStop();
		expect(takeableDiscard(s)?.id).toBe('hz-stop-0');
		expect(legalMoves(s)).toContainEqual({ type: 'takeDiscard', cardId: 'hz-stop-0' });
	});

	it('fires a claimed hazard at the opponent and ends the turn', () => {
		const s = discardedStop();
		const next = applyMove(s, { type: 'takeDiscard', cardId: 'hz-stop-0' });

		expect(next.players[1].battle.at(-1)).toEqual(HZ('stop')); // it landed on them
		// The log says where the card came from, as it does for every other take.
		expect(next.log.at(-1)?.text).toContain('from the discard pile');
		expect(next.discardPile).toEqual([]); // it came off the pile
		expect(next.players[0].skipsDraw).toBe(true); // paid next turn
		expect(next.current).toBe(1);
	});

	it('refuses a discarded hazard the opponent cannot be hit with', () => {
		// P1 is already stopped, so a second Stop is not a legal attack — and the
		// forfeited draw must not be booked for a play that never happens.
		const s = discardedStop();
		s.players[1] = player({ id: 1, battle: [RM('roll'), HZ('stop', 1)] });
		expect(takeableDiscard(s)).toBeNull();

		const same = applyMove(s, { type: 'takeDiscard', cardId: 'hz-stop-0' });
		expect(same.discardPile).toHaveLength(1);
		expect(same.players[0].skipsDraw).toBe(false);
		expect(same.current).toBe(0);
	});

	it('refuses a discarded hazard the opponent is immune to', () => {
		const s = discardedStop();
		s.players[1] = player({ id: 1, battle: [RM('roll')], safeties: ['rightOfWay'] });
		expect(takeableDiscard(s)).toBeNull();
	});

	it('lets the victim answer a claimed hazard with a Coup Fourré', () => {
		const s = discardedStop();
		s.players[1] = player({ id: 1, battle: [RM('roll')], hand: [SF('rightOfWay')] });
		const attacked = applyMove(s, { type: 'takeDiscard', cardId: 'hz-stop-0' });
		expect(attacked.phase).toBe('coupFourre');
		expect(activePlayer(attacked)).toBe(1);

		const countered = applyMove(attacked, { type: 'coupFourre', cardId: 'sf-rightOfWay' });
		expect(countered.players[1].coupsFourres).toBe(1);
		// The nullified hazard goes back where it was taken from, and the price of
		// taking it stands whether or not the attack landed.
		expect(countered.discardPile.map((c) => c.id)).toEqual(['hz-stop-0']);
		expect(countered.players[0].skipsDraw).toBe(true);
	});

	it('does not care who discarded the top card — your own counts', () => {
		// The card on top is on offer whoever put it there. Taking it back is no
		// stall: the take plays it, so it leaves the pile for good.
		const s = afterOpponentDiscard(RM('gasoline'), player({ id: 0, battle: [HZ('outOfGas')] }), {
			lastDiscard: { by: 0, cardId: 'rm-gasoline-0' }
		});
		expect(takeableDiscard(s)?.id).toBe('rm-gasoline-0');

		const next = applyMove(s, { type: 'takeDiscard', cardId: 'rm-gasoline-0' });
		expect(next.players[0].battle.at(-1)).toEqual(RM('gasoline'));
		expect(next.discardPile).toEqual([]);
	});

	it('offers only the top card — a buried one is out of reach', () => {
		// The Gasoline P0 needs is under a hazard they cannot fire at a stopped
		// P1, so there is nothing to take until the pile is disturbed.
		const s = afterOpponentDiscard(RM('gasoline'), player({ id: 0, battle: [HZ('outOfGas')] }), {
			discardPile: [RM('gasoline'), HZ('accident')]
		});
		expect(takeableDiscard(s)).toBeNull();
	});

	it('uncovers the next card the moment the one above it is taken', () => {
		// P1 takes the Spare Tire off the top; the Gasoline that was under it is
		// now the top card, and P0 — out of gas — can claim it on their turn.
		const s = state(
			player({ id: 0, battle: [HZ('outOfGas')] }),
			player({ id: 1, battle: [HZ('flatTire')] }),
			{
				current: 1,
				drawPile: [D(75, 8)],
				discardPile: [RM('gasoline'), RM('spareTire')]
			}
		);
		expect(takeableDiscard(s)?.id).toBe('rm-spareTire-0');

		const took = applyMove(s, { type: 'takeDiscard', cardId: 'rm-spareTire-0' });
		expect(took.players[1].battle.at(-1)).toEqual(RM('spareTire'));
		expect(took.current).toBe(0);
		expect(took.discardPile.map((c) => c.id)).toEqual(['rm-gasoline-0']);
		expect(takeableDiscard(took)?.id).toBe('rm-gasoline-0');
	});

	it('records lastDiscard, opening the window for the opponent', () => {
		const s = state(player({ id: 0, hand: [D(25)] }), player({ id: 1, battle: [HZ('outOfGas')] }), {
			current: 0,
			drawPile: [RM('gasoline'), D(75)]
		});
		const next = applyMove(s, { type: 'discard', cardId: 'd25-0' });
		expect(next.discardPile.map((c) => c.id)).toEqual(['d25-0']);
		expect(next.current).toBe(1);
		expect(takeableDiscard(next)).toBeNull(); // a 25 is no use to a stopped P1
		// Still recorded, though nothing here reads it: a peer on the build
		// before Scavenger mode needs it to offer its own player a take.
		expect(next.lastDiscard).toEqual({ by: 0, cardId: 'd25-0' });
	});

	it('a claimed safety is revealed at once, and takes its extra turn without a draw', () => {
		const s = afterOpponentDiscard(SF('extraTank'), player({ id: 0, battle: [HZ('outOfGas')] }));
		const deck = s.drawPile.length;
		const next = applyMove(s, { type: 'takeDiscard', cardId: 'sf-extraTank' });

		expect(next.players[0].safeties).toEqual(['extraTank']);
		expect(next.players[0].battle).toEqual([]); // the hazard was cleared
		expect(next.current).toBe(0); // safeties grant an extra turn…
		expect(next.drawPile.length).toBe(deck); // …whose draw is the debt
		expect(next.players[0].skipsDraw).toBe(false); // settled
	});
});

/* ---- classic rules: a discard is out of play ---------------------------- */

describe('classic rules (takeRule: none)', () => {
	/** P1 has just discarded the Gasoline that P0 is waiting for. */
	function afterGiftDiscard(over: Partial<GameState> = {}) {
		return state(player({ id: 0, battle: [HZ('outOfGas')] }), player({ id: 1 }), {
			takeRule: 'none',
			current: 0,
			drawPile: [D(75, 8), D(100, 9)],
			discardPile: [RM('gasoline')],
			lastDiscard: { by: 1, cardId: 'rm-gasoline-0' },
			...over
		});
	}

	it('never offers the take, however useful the card is', () => {
		const s = afterGiftDiscard();
		expect(takeableDiscard(s)).toBeNull();
		expect(legalMoves(s).some((m) => m.type === 'takeDiscard')).toBe(false);
	});

	it('ignores a take asked for anyway, and books no forfeited draw', () => {
		const s = afterGiftDiscard();
		const next = applyMove(s, { type: 'takeDiscard', cardId: 'rm-gasoline-0' });
		expect(next.discardPile.map((c) => c.id)).toEqual(['rm-gasoline-0']);
		expect(next.players[0].battle).toEqual([HZ('outOfGas')]);
		expect(next.players[0].skipsDraw).toBe(false);
		expect(next.current).toBe(0); // nothing happened at all
	});

	it('does not offer a discarded hazard either', () => {
		const s = afterGiftDiscard({
			discardPile: [HZ('stop')],
			lastDiscard: { by: 1, cardId: 'hz-stop-0' }
		});
		s.players[0] = player({ id: 0, battle: [RM('roll')] });
		s.players[1] = player({ id: 1, battle: [RM('roll')] });
		expect(takeableDiscard(s)).toBeNull();
	});

	it('ends the hand for an empty-handed player with the deck spent', () => {
		// The mirror of the Scavenger case: P0 throws away the one card that
		// would restart P1, and with no way to claim it the hand is over.
		const s = state(
			player({ id: 0, hand: [RM('gasoline')] }),
			player({ id: 1, hand: [], battle: [HZ('outOfGas')] }),
			{ takeRule: 'none', current: 0, drawPile: [] }
		);
		const next = applyMove(s, { type: 'discard', cardId: 'rm-gasoline-0' });

		expect(takeableDiscard(next)).toBeNull();
		expect(next.phase).toBe('gameOver');
		expect(legalMoves(next)).toEqual([]);
	});

	it('is the rule a game gets by default, and survives into the next hand', () => {
		const fresh = createGame({ mode: '1p' });
		expect(fresh.takeRule).toBe('none');
		expect(nextHand({ ...fresh, phase: 'gameOver' }).takeRule).toBe('none');
	});

	it('carries Scavenger mode into the next hand too', () => {
		const scavenger = createGame({ mode: '1p', takeRule: 'any' });
		expect(scavenger.takeRule).toBe('any');
		expect(nextHand({ ...scavenger, phase: 'gameOver' }).takeRule).toBe('any');
	});
});
