<script lang="ts">
	/**
	 * The one connection indicator, shown wherever a peer is on the other end:
	 * the lobby and the board both use this rather than each drawing their own.
	 *
	 * It reduces `netPhase` to the three things a player can act on — it is
	 * working, it is being repaired, it is gone — so "the path blipped" and "we
	 * are rebuilding the whole connection" look the same here, because to the
	 * person waiting they are the same.
	 */
	import { game } from '$lib/stores/game.svelte';

	let { label = false }: { label?: boolean } = $props();

	const phase = $derived(
		game.netPhase === 'live' ? 'live' : game.netPhase === 'lost' ? 'lost' : 'reconnecting'
	);
	const dot = $derived(
		phase === 'live' ? 'bg-emerald-400' : phase === 'lost' ? 'bg-rose-400' : 'bg-amber-400 animate-pulse'
	);
	const text = $derived(
		phase === 'live' ? 'Connected' : phase === 'lost' ? 'Connection lost' : 'Reconnecting…'
	);
</script>

<span class="inline-flex items-center gap-1.5">
	<span class="h-2 w-2 rounded-full {dot}"></span>
	{#if label}
		<span class="font-display text-xs font-bold uppercase tracking-widest text-white/60">{text}</span>
	{:else}
		<!-- The dot alone says nothing to a screen reader. -->
		<span class="sr-only">{text}</span>
	{/if}
</span>
