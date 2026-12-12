<script lang="ts">
	import type { Card as CardT } from '$lib/game/cards';
	import { HAND_SIZE } from '$lib/game/engine';
	import Card, { SIZE } from './Card.svelte';

	let {
		cards,
		playableIds,
		selectedId = null,
		locked = false,
		labelFor,
		onselect
	}: {
		cards: CardT[];
		playableIds: Set<string>;
		selectedId?: string | null;
		locked?: boolean;
		/**
		 * The accessible name for one card. Tapping a card means different
		 * things before and after it is selected, so the name cannot be the
		 * card's own label alone — see `handLabel` in Board.svelte.
		 */
		labelFor?: (card: CardT) => string;
		onselect: (id: string) => void;
	} = $props();

	/**
	 * A hand holds `HAND_SIZE` cards between turns and one more right after the
	 * draw, so seven slots is the most it ever needs. Without the empty ones a
	 * shorter hand re-centres, which moves every card still in it — the player
	 * looks away for the opponent's turn and comes back to a rearranged hand.
	 * The blanks hold that width open instead.
	 */
	const SLOTS = HAND_SIZE + 1;
	const blanks = $derived(Math.max(0, SLOTS - cards.length));
</script>

<div
	class="flex flex-wrap items-end justify-center gap-x-4 gap-y-5 px-2 sm:gap-x-5"
	class:pointer-events-none={locked}
>
	{#each cards as card (card.id)}
		<Card
			{card}
			playable={!locked && playableIds.has(card.id)}
			selected={card.id === selectedId}
			dim={locked}
			label={labelFor?.(card)}
			size="md"
			onclick={() => onselect(card.id)}
		/>
	{/each}
	{#each { length: blanks } as _, i (i)}
		<div class="{SIZE.md.w} {SIZE.md.h} shrink-0" aria-hidden="true"></div>
	{/each}
</div>
