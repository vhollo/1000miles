<script lang="ts">
	import type { Card as CardT } from '$lib/game/cards';
	import Card from './Card.svelte';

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
</div>
