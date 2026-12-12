<script lang="ts">
	import { base } from '$app/paths';
	import BackButton from '$lib/components/BackButton.svelte';
	import Card from '$lib/components/Card.svelte';
	import {
		DISTANCE_COUNTS,
		HAZARD_META,
		REMEDY_META,
		SAFETY_META,
		type DistanceValue,
		type Hazard,
		type Remedy,
		type Safety
	} from '$lib/game/cards';
	// Integer-like keys come back in ascending order, so this is 25 → 200.
	const distances = Object.keys(DISTANCE_COUNTS).map(Number) as DistanceValue[];
	const hazards = Object.keys(HAZARD_META) as Hazard[];
	const remedies = Object.keys(REMEDY_META) as Remedy[];
	const safeties = Object.keys(SAFETY_META) as Safety[];
</script>

<svelte:head>
	<title>How to play — Mille Bornes</title>
</svelte:head>

<main class="safe-top safe-bottom mx-auto max-w-md px-5 pb-6">
	<BackButton href="{base}/" class="-ml-1" />
	<h1 class="mt-3 font-display text-3xl font-extrabold text-white">How to play</h1>

	<section class="mt-5 rounded-2xl border-2 border-white bg-white/85 p-4">
		<h2 class="font-display text-lg font-extrabold text-asphalt">🏁 Goal</h2>
		<p class="mt-1 text-sm text-asphalt/75">
			Be the first to travel <strong>exactly 1000 miles</strong> by playing distance cards. You can
			only drive when you have a green light and no hazard is blocking you.
		</p>
		<div class="mt-3 flex justify-center gap-1.5">
			{#each distances as d (d)}
				<Card card={{ id: `rules-${d}`, kind: 'distance', value: d }} size="sm" label="{d} miles" />
			{/each}
		</div>
		<p class="mt-3 text-sm text-asphalt/75">
			Reaching 1000 ends the hand, not the match. Every hand is scored and the scores add up: the
			<strong>first to 3000 points</strong> wins.
		</p>
	</section>

	<section class="mt-4 rounded-2xl border-2 border-white bg-white/85 p-4">
		<h2 class="font-display text-lg font-extrabold text-asphalt">🔁 Your turn</h2>
		<p class="mt-1 text-sm text-asphalt/75">
			Draw a card, then play one or discard one. Tap a card, then tap it again to play or discard
			it. You need a
			<strong>Roll (🟢)</strong> before your first mile, and again after any blocking hazard.
		</p>
	</section>

	<section class="mt-4 rounded-2xl border-2 border-amber-200 bg-amber-50 p-4">
		<h2 class="font-display text-lg font-extrabold text-amber-600">
			🗑️ The discard pile — two ways to play
		</h2>
		<p class="mt-1 text-sm text-asphalt/75">
			Whoever starts the game picks one of these before the deal, and it holds for the whole match.
			While a game is running, a <strong>PREDATOR MODE</strong> badge at the top of the board is
			what tells you taking is on.
		</p>

		<p class="mt-3 text-sm text-asphalt/75">
			<strong>
				<img
					src="{base}/icons/rule-classic.svg"
					alt=""
					class="inline-block h-[1.15em] w-auto align-[-0.2em]"
				/> Classic rules.
			</strong> The original card game: a card that has been discarded is
			out of play. The pile only ever grows.
		</p>

		<p class="mt-3 text-sm text-asphalt/75">
			<strong>
				<img
					src="{base}/icons/rule-predator.png"
					alt=""
					class="inline-block h-[1.15em] w-auto align-[-0.2em]"
				/> Predator mode.
			</strong> The <strong>top discard</strong> is yours to take, as long as you can play it
			right away. Tap the pile twice and it goes straight into play — miles onto your road, a
			<strong>hazard at your opponent</strong>. That is <strong>your move for the turn</strong>,
			and you pay by <strong>starting your next turn without a draw</strong>.
		</p>
		<p class="mt-2 text-xs text-asphalt/70">
			It doesn't matter who threw the card away — your own discard counts too.
		</p>
	</section>

	<section class="mt-4 rounded-2xl border-2 border-white bg-white/85 p-4">
		<h2 class="font-display text-lg font-extrabold text-rose-600">💥 Hazards — attack opponents</h2>
		<ul class="mt-2 grid grid-cols-2 gap-1">
			{#each hazards as h (h)}
				<li class="flex items-center gap-2 text-sm text-asphalt/75">
					<span class="text-lg">{HAZARD_META[h].emoji}</span>
					<strong>{HAZARD_META[h].label}</strong>
				</li>
			{/each}
		</ul>
		<p class="mt-2 text-xs text-asphalt/70">
			You can only attack an opponent who is rolling. Speed Limit caps them at 50 mi until they clear it.
		</p>
	</section>

	<section class="mt-4 rounded-2xl border-2 border-white bg-white/85 p-4">
		<h2 class="font-display text-lg font-extrabold text-emerald-600">🔧 Remedies — fix yourself</h2>
		<ul class="mt-2 grid grid-cols-2 gap-1">
			{#each remedies as r (r)}
				<li class="flex items-center gap-2 text-sm text-asphalt/75">
					<span class="text-lg">{REMEDY_META[r].emoji}</span>
					<strong>{REMEDY_META[r].label}</strong>
				</li>
			{/each}
		</ul>
	</section>

	<section class="mt-4 rounded-2xl border-2 border-violet-200 bg-violet-50 p-4">
		<h2 class="font-display text-lg font-extrabold text-violet-600">🛡️ Safeties &amp; Coup Fourré</h2>
		<ul class="mt-2 grid grid-cols-2 gap-1">
			{#each safeties as s (s)}
				<li class="flex items-center gap-2 text-sm text-asphalt/75">
					<span class="text-lg">{SAFETY_META[s].emoji}</span>
					<strong>{SAFETY_META[s].label}</strong>
				</li>
			{/each}
		</ul>
		<p class="mt-2 text-sm text-asphalt/75">
			A safety makes you immune forever and lets you play again. If an opponent plays the matching
			hazard <em>just</em> as you hold its safety, reveal it for a <strong>Coup Fourré</strong>:
			the attack never lands, the safety costs you no turn, you draw a replacement for it, and you
			score <strong class="text-violet-600">+300 points</strong>!
		</p>
	</section>

	<section class="mt-4 rounded-2xl border-2 border-white bg-white/85 p-4">
		<h2 class="font-display text-lg font-extrabold text-asphalt">🏆 Scoring</h2>
		<ul class="mt-2 space-y-0.5 text-sm text-asphalt/75">
			<li>Distance — 1 pt per mile</li>
			<li>Each safety — 100 · all four — +300</li>
			<li>Each Coup Fourré — 300</li>
			<li>Trip completed — 400</li>
			<li>Safe trip (no 200s) — 300</li>
			<li>Delayed action (deck ran out) — 300</li>
			<li>Shutout (opponent on 0 miles) — 500</li>
		</ul>
	</section>

	<a
		href="{base}/"
		class="mt-6 block rounded-2xl bg-road-500 px-5 py-4 text-center font-display text-lg font-extrabold text-white
			shadow-[0_5px_0_var(--color-road-700)] transition active:translate-y-1 active:shadow-none"
	>
		Let's drive →
	</a>
</main>
