<script lang="ts">
	import { onMount } from 'svelte';
	import { fly } from 'svelte/transition';
	import { goto } from '$app/navigation';
	import { base } from '$app/paths';
	import BackButton from '$lib/components/BackButton.svelte';
	import Board from '$lib/components/Board.svelte';
	import LinkDot from '$lib/components/LinkDot.svelte';
	import { game, savedOnlineSession } from '$lib/stores/game.svelte';
	import { modals } from '$lib/stores/modal.svelte';
	import type { PlayerIndex } from '$lib/game/state';

	let ready = $state(false);

	/**
	 * A lost connection is not always a lost match: while the room the two
	 * players met in is still open, there is something to try. Read when the
	 * panel appears rather than continuously — it is a localStorage lookup,
	 * and nothing else changes it while the panel is up.
	 */
	let canTryAgain = $state(false);
	let trying = $state(false);
	$effect(() => {
		if (game.netPhase === 'lost' && !game.peerLeft) canTryAgain = !!savedOnlineSession();
	});

	async function tryAgain() {
		trying = true;
		const ok = await game.resumeOnline();
		trying = false;
		// The room went while the panel was up; there is nothing left to offer.
		if (!ok) canTryAgain = false;
	}

	// Keep the screen awake so mobile browsers don't suspend JS and drop the connection.
	let wakeLock: WakeLockSentinel | null = null;
	async function acquireWakeLock() {
		try {
			if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
		} catch { /* not granted — proceed without it */ }
	}
	function onVisibilityChange() {
		if (document.visibilityState === 'visible') acquireWakeLock();
	}

	onMount(() => {
		acquireWakeLock();
		document.addEventListener('visibilitychange', onVisibilityChange);

		// Online guests may arrive a beat before the first state broadcast.
		if (game.state || game.isOnline) ready = true;
		else if (savedOnlineSession()) {
			// The page was reloaded in the middle of an online match. The match
			// and the room it was played in are both still on this device, so
			// put the board back up and rebuild the connection underneath it.
			ready = true;
			void game.resumeOnline();
		} else if (game.resume()) ready = true;
		else goto(`${base}/`);

		// One cleanup for every path: the wake lock has to be released and the
		// listener dropped whether or not there was a game to show.
		return () => {
			wakeLock?.release().catch(() => {});
			wakeLock = null;
			document.removeEventListener('visibilitychange', onVisibilityChange);
		};
	});

	// Pass-and-play hand-off (offline 2P only).
	let covered = $state(false);
	/** Whoever was last to move: they hold the device. */
	let prevActive: PlayerIndex | null = null;

	// Online: you always sit in your own seat. Offline solo: seat 0; offline 2P:
	// whoever is active (with a hand-off gate between turns). Once the hand is
	// over nobody is: the board stays in view until the scoreboard opens, and a
	// hand that ends on an empty deck has already passed the turn on, so it must
	// not turn round to face the other player.
	const viewer = $derived<PlayerIndex>(
		game.isOnline
			? game.seat
			: game.mode === '1p'
				? 0
				: game.isOver
					? (prevActive ?? game.active)
					: game.active
	);

	$effect(() => {
		const a = game.active;
		if (!game.isOnline && game.mode === '2p' && !game.isOver) {
			if (prevActive !== null && a !== prevActive) covered = true;
		}
		if (!game.isOver || prevActive === null) prevActive = a;
	});

	function quit() {
		game.clear();
		goto(`${base}/`);
	}

	const label = $derived(game.isOnline ? 'Online' : game.mode === '1p' ? 'Solo' : '2 Player');

	/** The other player's name, for the panel shown once a session has ended. */
	const opponentName = $derived(game.state?.players[game.seat === 0 ? 1 : 0].name ?? 'They');
</script>

<svelte:head>
	<title>Mille Bornes — Playing</title>
</svelte:head>

{#if ready}
	<div class="flex min-h-[100dvh] flex-col">
		<header class="safe-top flex items-center justify-between gap-2 px-4 pb-2">
			<!-- The Coup Fourré prompt and the end-of-hand scoreboard are both
			     `fixed inset-0 z-50`, so they cover this header too. Quit stayed
			     visible through the backdrop and took no taps; now it steps aside
			     while a dialog is up, and the dialog carries its own way out. -->
			<div class={modals.any ? 'invisible' : ''} inert={modals.any}>
				<BackButton label="Quit" onclick={quit} />
			</div>
			<div class="text-center leading-tight">
				<p
					class="flex items-center justify-center gap-1.5 font-display text-sm font-extrabold text-white/70"
				>
					{#if game.isOnline}
						<LinkDot />
					{/if}
					{label}{#if game.state}
						· Hand {game.state.hand}{/if}{#if game.state?.takeRule === 'any'}
						<span
							class="rounded-full bg-amber-400/90 px-1.5 py-px text-[0.55rem] font-black uppercase tracking-wide text-asphalt"
							title="Predator mode — the top card of the discard pile can be claimed"
						>
							predator mode
						</span>
					{/if}
				</p>
				{#if game.state?.matchScores}
					<p class="font-display text-xs font-bold tabular-nums text-white/40">
						{game.state.matchScores[0]} – {game.state.matchScores[1]}
						<span class="font-semibold text-white/30">to {game.state.matchTarget}</span>
					</p>
				{/if}
			</div>
			<span class="w-[4.75rem] shrink-0"></span>
		</header>

		<div class="relative flex-1">
			{#if game.state}
				<Board {viewer} />
			{:else}
				<div class="grid h-full place-items-center text-center">
					<div>
						<div class="mb-2 text-4xl">🛰️</div>
						<p class="font-display font-bold text-white/70">Connecting…</p>
					</div>
				</div>
			{/if}

			{#if covered}
				<div
					class="absolute inset-0 z-40 grid place-items-center bg-felt/95 backdrop-blur-md"
					transition:fly={{ y: 20, duration: 200 }}
				>
					<div class="text-center">
						<div class="mb-3 text-5xl">🤝</div>
						<p class="font-display text-sm font-bold uppercase tracking-widest text-white/50">
							Pass the device to
						</p>
						<h2 class="font-display text-3xl font-extrabold text-white">
							{game.state?.players[game.active].name}
						</h2>
						<button
							onclick={() => (covered = false)}
							class="mt-6 rounded-xl border-2 border-blue-400 bg-mb-blue px-8 py-4 font-display text-lg font-black text-white
								shadow-[0_5px_0_#102f6e] transition active:translate-y-1 active:shadow-none"
						>
							I'm ready
						</button>
					</div>
				</div>
			{/if}

			{#if game.isOnline && (game.netPhase === 'stale' || game.rebuilding) && game.state}
				<!-- The connection is being repaired — either a blip on the same path, or
				     a whole new connection through the room the two players met in. The
				     table stays visible and playable either way: a move made now is held
				     and sent as soon as there is a path to send it on. -->
				<div class="pointer-events-none absolute inset-x-0 top-0 z-40 flex justify-center px-4 pt-2">
					<div
						class="flex items-center gap-2 rounded-full bg-amber-400/95 px-4 py-2 font-display text-sm font-black text-asphalt shadow-[0_3px_0_rgba(0,0,0,0.25)]"
					>
						<span class="h-2.5 w-2.5 animate-ping rounded-full bg-asphalt/70"></span>
						{game.holdingMove ? 'Reconnecting — your move is waiting' : 'Reconnecting…'}
					</div>
				</div>
			{/if}

			<!-- Not while the scoreboard is up: that modal is on top of this panel
			     and now says the same thing itself, next to the final standings. -->
			{#if game.isOnline && game.netPhase === 'lost' && game.state && !game.isOver}
				<div class="absolute inset-0 z-40 grid place-items-center bg-felt/95 backdrop-blur-md">
					<div class="max-w-xs text-center">
						<div class="mb-3 text-5xl">{game.peerLeft ? '👋' : '🔌'}</div>
						<h2 class="font-display text-2xl font-extrabold text-white">
							{game.peerLeft ? `${opponentName} left the table` : 'Connection lost'}
						</h2>
						<p class="mt-1 text-sm text-white/60">
							{game.peerLeft
								? 'They closed the game on their device.'
								: (game.netError ?? 'The connection to the other player could not be repaired.')}
						</p>
						{#if canTryAgain}
							<p class="mt-2 text-sm text-white/60">
								Your table is still open, so the game can go on if they come back.
							</p>
							<button
								onclick={tryAgain}
								disabled={trying}
								class="mt-6 w-full rounded-xl border-2 border-green-400 bg-mb-green px-8 py-4 font-display text-lg font-black text-white
									shadow-[0_5px_0_#145a14] transition active:translate-y-1 active:shadow-none disabled:opacity-60"
							>
								{trying ? 'Trying…' : '↻ Try again'}
							</button>
							<button
								onclick={quit}
								class="mt-3 w-full rounded-xl border-2 border-white/25 px-8 py-3 font-display font-black text-white/70 transition active:translate-y-0.5"
							>
								Back to menu
							</button>
						{:else}
							<button
								onclick={quit}
								class="mt-6 rounded-xl border-2 border-blue-400 bg-mb-blue px-8 py-4 font-display text-lg font-black text-white
									shadow-[0_5px_0_#102f6e] transition active:translate-y-1 active:shadow-none"
							>
								Back to menu
							</button>
						{/if}
					</div>
				</div>
			{/if}
		</div>
	</div>
{/if}
