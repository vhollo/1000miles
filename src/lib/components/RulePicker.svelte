<script lang="ts">
	import { game } from '$lib/stores/game.svelte';
	import type { TakeRule } from '$lib/game/state';

	/**
	 * The discard rule, chosen before the deal by whoever is starting the game.
	 *
	 * Two states, not three: `picking` is the chooser the starting player sees,
	 * `fixed` is the same information as a read-only line for the other player
	 * and for a game already under way. The fixed form is deliberately the same
	 * words in the same order, so nobody has to work out whether the mode they
	 * were shown is the mode they are playing.
	 */
	let {
		rule,
		fixed = false,
		compact = false
	}: { rule?: TakeRule; fixed?: boolean; compact?: boolean } = $props();

	// Left out, the picker shows the standing preference — and must keep showing
	// it as it changes, which a destructuring default would not do.
	const current = $derived(rule ?? game.takeRule);

	const OPTIONS: { value: TakeRule; label: string; blurb: string; emoji: string }[] = [
		{
			value: 'none',
			label: 'Classic rules',
			blurb: 'The original card game.',
			emoji: '📕'
		},
		{
			value: 'any',
			label: 'Scavenger',
			blurb: 'You can take the top card of the discard pile.',
			emoji: '🦝'
		}
	];

	const active = $derived(OPTIONS.find((o) => o.value === current) ?? OPTIONS[0]);
</script>

{#if fixed}
	<p class="text-center text-xs font-bold text-white/60">
		<span aria-hidden="true">{active.emoji}</span>
		<span class="text-white/80">{active.label}</span>
		— {active.blurb}
	</p>
{:else}
	<fieldset class="flex flex-col gap-2">
		<legend class="mb-1 w-full text-center text-[0.6rem] font-bold uppercase tracking-widest text-white/40">
			Taking the discard
		</legend>
		<div class="grid grid-cols-2 gap-2">
			{#each OPTIONS as o (o.value)}
				{@const on = current === o.value}
				<button
					type="button"
					aria-pressed={on}
					onclick={() => game.setTakeRule(o.value)}
					class="flex flex-col rounded-xl border-2 px-3 py-2 text-left transition active:translate-y-0.5
						{on
						? 'border-amber-300 bg-amber-400/90 text-asphalt shadow-[0_4px_0_#b45309]'
						: 'border-white/20 bg-white/10 text-white/70 hover:bg-white/20'}"
				>
					<span class="block font-display text-sm font-black">
						<span aria-hidden="true">{o.emoji}</span> {o.label}
					</span>
					{#if !compact}
						<span class="mt-0.5 block text-[0.65rem] font-bold leading-tight {on ? 'text-asphalt/70' : 'text-white/45'}">
							{o.blurb}
						</span>
					{/if}
				</button>
			{/each}
		</div>
	</fieldset>
{/if}
