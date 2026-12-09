import { describe, it, expect } from 'vitest';
import { applyMove, createGame, takeableDiscard } from './engine';
import { chooseMove } from './ai';
import { GOAL, totalMiles } from './rules';
import type { Card, DistanceValue, Hazard, Remedy } from './cards';
import type { GameState, PlayerState, TakeRule } from './state';

/* ---- tiny card + state builders --------------------------------------- */

const D = (value: DistanceValue, i = 0): Card => ({ id: `d${value}-${i}`, kind: 'distance', value });
const RM = (remedy: Remedy, i = 0): Card => ({ id: `rm-${remedy}-${i}`, kind: 'remedy', remedy });
const HZ = (hazard: Hazard, i = 0): Card => ({ id: `hz-${hazard}-${i}`, kind: 'hazard', hazard });

function player(p: Partial<PlayerState> & { id: 0 | 1 }): PlayerState {
	return {
		name: p.id === 0 ? 'You' : 'CPU',
		isAI: p.id === 1,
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
 * The AI (player 1) to move, stuck under an accident it cannot remedy.
 * `takeRule` defaults to Scavenger mode, which is the rule under which a discard
 * is also a gift and most of these cases have anything to weigh.
 */
function stuckAI(hand: Card[], human: PlayerState, takeRule: TakeRule = 'any'): GameState {
	return {
		mode: '1p',
		takeRule,
		seed: 1,
		players: [human, player({ id: 1, hand, battle: [RM('roll'), HZ('accident')] })],
		current: 1,
		drawPile: [D(25, 9)],
		discardPile: [],
		phase: 'play',
		pending: null,
		lastDiscard: null,
		winner: null,
		deckExhaustedAt: null,
		turn: 4,
		log: [],
		matchTarget: 5000,
		matchScores: [0, 0],
		hand: 1,
		matchWinner: null
	};
}

/** The card the human could claim if the AI made `move` on `s`. */
function giftAfter(s: GameState, move: ReturnType<typeof chooseMove>): Card | null {
	return takeableDiscard(applyMove(s, move));
}

describe.each(['none', 'any'] as TakeRule[])('AI self-play (takeRule: %s)', (takeRule) => {
	it('completes a hand for many seeds without illegal states', () => {
		let winners = 0;
		const CAP = 1500;

		for (let seed = 0; seed < 40; seed++) {
			let s = createGame({ mode: '1p', seed, takeRule });
			let guard = 0;

			while (s.phase !== 'gameOver') {
				s = applyMove(s, chooseMove(s));
				expect(totalMiles(s.players[0])).toBeLessThanOrEqual(GOAL);
				expect(totalMiles(s.players[1])).toBeLessThanOrEqual(GOAL);
				if (++guard > CAP) throw new Error(`seed ${seed} did not terminate within ${CAP} moves`);
			}

			if (s.winner !== null) {
				winners++;
				expect(totalMiles(s.players[s.winner])).toBe(GOAL);
			}
		}

		// The AI should actually finish trips, not just exhaust the deck every time.
		expect(winners).toBeGreaterThan(0);
	}, 20000);
});

describe('AI discards (Scavenger mode: the opponent may claim them)', () => {
	it('keeps End of Limit rather than handing it to a speed-limited human', () => {
		const human = player({
			id: 0,
			battle: [RM('roll')],
			speed: [HZ('speedLimit')],
			distance: miles(300)
		});
		const s = stuckAI([RM('endOfLimit'), D(25)], human);

		const move = chooseMove(s);

		expect(move).toEqual({ type: 'discard', cardId: 'd25-0' });
		// They can still claim the 25 — worth 25 miles at the price of a draw —
		// which beats handing them their speed limit back.
		expect(giftAfter(s, move)).toEqual(D(25));
	});

	it('does let the same card go when the human has no speed limit to lift', () => {
		const human = player({ id: 0, battle: [RM('roll')], distance: miles(300) });
		const s = stuckAI([RM('endOfLimit'), D(25)], human);

		// Dead weight for both of us now: the human cannot play it either.
		expect(chooseMove(s)).toEqual({ type: 'discard', cardId: 'rm-endOfLimit-0' });
	});

	it('never discards the mileage that would complete the human\'s trip', () => {
		const human = player({ id: 0, battle: [RM('roll')], distance: miles(925) });
		const s = stuckAI([D(75), D(25)], human);

		const move = chooseMove(s);

		expect(move).toEqual({ type: 'discard', cardId: 'd25-0' });
		const gift = giftAfter(s, move);
		expect(gift && totalMiles(human) + (gift.kind === 'distance' ? gift.value : 0)).not.toBe(GOAL);
	});

	it('spends an unplayable hazard before a remedy the human is waiting for', () => {
		const human = player({
			id: 0,
			battle: [RM('roll'), HZ('outOfGas')], // stopped: cannot be attacked, needs Gasoline
			distance: miles(300)
		});
		const s = stuckAI([RM('gasoline'), HZ('stop')], human);

		const move = chooseMove(s);

		expect(move).toEqual({ type: 'discard', cardId: 'hz-stop-0' });
		// Not a gift even in Scavenger mode: a blocking hazard is already on them,
		// so a second one is no legal attack and the Stop cannot be claimed.
		expect(giftAfter(s, move)).toBeNull();
	});

	it('will not hand over a hazard the human could fire straight back', () => {
		// A Speed Limit is the one hazard that can be ammunition for them while
		// being no attack for us: the human is already limited, so we cannot play
		// it — but we are not, so they could take it and limit us. A spare Roll is
		// the safer thing to let go of.
		const human = player({
			id: 0,
			battle: [RM('roll')],
			speed: [HZ('speedLimit')],
			distance: miles(300)
		});
		const s = stuckAI([HZ('speedLimit', 1), RM('roll', 1), RM('roll', 2)], human);

		const move = chooseMove(s);

		// Either spare Roll will do — what matters is that the Speed Limit stays.
		expect(move.type).toBe('discard');
		expect(move).not.toEqual({ type: 'discard', cardId: 'hz-speedLimit-1' });
		expect(giftAfter(s, move)).toBeNull(); // a Roll is no use to a rolling human
	});

	it('claims a thrown-away hazard when it has no attack of its own', () => {
		// Nothing in hand is playable and the human is rolling and clear. Their
		// discarded Stop is both an attack and a free one, bar next turn's draw.
		const human = player({ id: 0, battle: [RM('roll')], distance: miles(300) });
		const s: GameState = {
			...stuckAI([RM('roll', 1)], human),
			discardPile: [HZ('stop')],
			lastDiscard: { by: 0, cardId: 'hz-stop-0' }
		};

		expect(takeableDiscard(s)).toEqual(HZ('stop'));
		expect(chooseMove(s)).toEqual({ type: 'takeDiscard', cardId: 'hz-stop-0' });
	});

	it('prefers its own hazard over one off the pile — that one costs a draw', () => {
		const human = player({ id: 0, battle: [RM('roll')], distance: miles(800) });
		const s: GameState = {
			...stuckAI([HZ('accident')], human),
			discardPile: [HZ('stop')],
			lastDiscard: { by: 0, cardId: 'hz-stop-0' }
		};

		expect(takeableDiscard(s)).toEqual(HZ('stop'));
		expect(chooseMove(s)).toEqual({ type: 'play', cardId: 'hz-accident-0', target: 0 });
	});

	it('stops paying for denial under classic rules', () => {
		// The same hand as the first case in this block. There the AI keeps End of
		// Limit because the human could claim it; under the original rule nobody
		// can claim anything, so the spare remedy is simply the right card to let
		// go of and the 25 miles stay in hand.
		const human = player({
			id: 0,
			battle: [RM('roll')],
			speed: [HZ('speedLimit')],
			distance: miles(300)
		});
		const s = stuckAI([RM('endOfLimit'), D(25)], human, 'none');

		const move = chooseMove(s);

		expect(move).toEqual({ type: 'discard', cardId: 'rm-endOfLimit-0' });
		expect(giftAfter(s, move)).toBeNull(); // and it is no gift: nothing is
	});

	it('weighs the gift against the points it would cost to deny it', () => {
		const human = player({
			id: 0,
			battle: [RM('roll')],
			speed: [HZ('speedLimit')],
			distance: miles(300)
		});

		// A 25 is cheap enough to throw instead (see above), a 200 is not: the
		// long haul is worth more to us than the limit is to them.
		expect(chooseMove(stuckAI([RM('endOfLimit'), D(200)], human))).toEqual({
			type: 'discard',
			cardId: 'rm-endOfLimit-0'
		});
	});
});
