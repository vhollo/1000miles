<script lang="ts">
	import { game } from '$lib/stores/game.svelte';
	import { partners } from '$lib/partners/store.svelte';
	import { pushSupported } from '$lib/push/client';
	import LinkDot from './LinkDot.svelte';
	import PushToggle from './PushToggle.svelte';
	import RulePicker from './RulePicker.svelte';

	let saving = $state(false);
	let saved = $state(false);
	let couldNotInvite = $state(false);

	let peer = $derived(game.peer);
	let known = $derived(peer ? partners.byPeerId(peer.peerId) : undefined);
	let theySavedUs = $derived(!!game.peerToken || !!known?.theirToken);
	let isHost = $derived(game.role === 'host');

	// A peer on an older build never introduces itself; there is nothing to save
	// and nobody to invite later, so the lobby just gets out of the way.
	let oldBuild = $derived(game.namesSettled && !peer);

	/**
	 * The rule this match will be played under. The host has already dealt by
	 * the time the lobby renders, so this is the dealt hand's own rule; until
	 * the host's first broadcast reaches the guest there is nothing truthful to
	 * show, and the line stays away rather than guessing from our own setting.
	 */
	let matchRule = $derived(game.state?.takeRule);

	/**
	 * The guest is ready by virtue of being here: arriving in the lobby is the
	 * whole of what the old "I'm ready" button said. The host's own button is
	 * what starts the game, so there is only ever one tap between two people
	 * and the deal.
	 */
	$effect(() => {
		if (!isHost && game.connected) game.markReady();
	});

	/**
	 * The peer handed us the right to invite them — store it against them, but
	 * only once they are someone we have chosen to remember. The saved list is
	 * the people *we* saved, not the people who saved us: creating a record for
	 * them here took this card off the screen before its button was ever
	 * pressed, so we never issued a token of our own and they were left unable
	 * to invite us back. Until we save them the token waits in `game.peerToken`,
	 * and `savePartner` writes it in.
	 */
	function keepPeerToken() {
		const id = peer?.peerId;
		const token = game.peerToken;
		const current = id ? partners.byPeerId(id) : undefined;
		if (!id || !token || !current || current.theirToken === token) return;
		partners.patch(id, { theirToken: token });
	}

	$effect(keepPeerToken);

	/**
	 * A partner we have saved should be holding our invite token. If they are
	 * not — notifications were off when we saved them, or an earlier build of
	 * this screen hid the save button before we ever issued one — then meeting
	 * them again is the chance to hand one over, with no second tap to ask for:
	 * saving them was the permission. `issuing` keeps two overlapping runs from
	 * minting two tokens for the same partner.
	 */
	let issuing = false;

	$effect(() => {
		const id = known?.peerId;
		if (!id || known!.ourToken || saving || issuing || !game.connected) return;
		issuing = true;
		void partners
			.issueToken(id)
			.then((token) => {
				if (!token) return;
				game.sendPartnerToken(token);
				couldNotInvite = false;
			})
			.finally(() => {
				issuing = false;
			});
	});

	/**
	 * Remember this partner, and give them what they need to invite us back.
	 * The push side is allowed to fail: being remembered by name is still worth
	 * something, and the room code always works.
	 */
	async function savePartner() {
		if (!peer) return;
		saving = true;
		partners.save(peer.peerId, peer.name);
		partners.markPlayed(peer.peerId);
		keepPeerToken();

		const token = await partners.issueToken(peer.peerId);
		if (token) game.sendPartnerToken(token);
		else couldNotInvite = true;

		saved = true;
		saving = false;
	}
</script>

<div class="flex flex-col gap-4">
	{#if !game.namesSettled}
		<div class="flex items-center justify-center gap-2 text-white/60">
			<span class="h-3 w-3 animate-ping rounded-full bg-amber-400"></span>
			<span class="font-display font-bold">Saying hello…</span>
		</div>
	{:else}
		<div
			class="rounded-2xl border-2 border-white/20 bg-white/10 p-4 text-center backdrop-blur-sm shadow-[0_4px_24px_rgba(0,0,0,0.3)]"
		>
			<p class="flex items-center justify-center">
				<LinkDot label />
			</p>
			<p class="mt-1 font-display text-3xl font-black text-white">
				{peer ? peer.name : 'your opponent'}
			</p>
			{#if oldBuild}
				<p class="mt-2 text-xs text-white/50">
					They're on an older version of the app, so we can't remember them yet.
				</p>
			{:else if known && !saved}
				<p class="mt-2 text-sm text-white/60">Good to see them again 👋</p>
			{/if}
		</div>

		<!-- The game first: nothing optional stands between two people and the deal. -->
		{#if isHost}
			<button
				onclick={() => game.startOnline()}
				class="rounded-xl border-2 border-blue-400 bg-mb-blue px-5 py-4 font-display text-lg font-black text-white shadow-[0_5px_0_#102f6e] transition active:translate-y-1 active:shadow-none"
			>
				▶ Start the game
			</button>
			{#if matchRule}
				<div class="rounded-xl border-2 border-white/15 bg-white/5 px-3 py-2 backdrop-blur-sm">
					<RulePicker rule={matchRule} compact />
				</div>
			{/if}
		{:else}
			<div class="flex items-center justify-center gap-2 text-white/50">
				<span class="h-3 w-3 animate-ping rounded-full bg-amber-400"></span>
				<span class="font-display font-bold">
					Waiting for {peer?.name ?? 'the host'} to start…
				</span>
			</div>
			{#if matchRule}
				<RulePicker rule={matchRule} fixed />
			{/if}
		{/if}

		{#if peer && !known && !saved}
			<div class="rounded-2xl border-2 border-white/20 bg-white/10 p-4 backdrop-blur-sm">
				<p class="font-display font-black text-white">Save {peer.name} as a partner?</p>
				<p class="mt-1 mb-3 text-sm text-white/60">
					{#if theySavedUs}
						They have saved you. Save them too, and either of you can start the next game
						with one tap, without swapping codes.
					{:else}
						Then either of you can start the next game with one tap, without swapping codes.
					{/if}
				</p>
				<button
					onclick={savePartner}
					disabled={saving}
					class="w-full rounded-xl border-2 border-green-400 bg-mb-green px-4 py-3 font-display font-black text-white shadow-[0_4px_0_#145a14] transition active:translate-y-0.5 active:shadow-none disabled:opacity-60"
				>
					{saving ? 'Saving…' : `💾 Save ${peer.name}`}
				</button>
				{#if pushSupported()}
					<div class="mt-3 border-t border-white/10 pt-3">
						<PushToggle compact />
					</div>
				{/if}
			</div>
		{:else if saved}
			<p class="rounded-xl bg-white/10 px-3 py-2 text-sm font-semibold text-white/70">
				✓ {peer?.name} saved.
				{#if couldNotInvite}
					Notifications are off, so they can't ping you yet — you can turn them on any time.
				{:else if theySavedUs}
					You've both saved each other.
				{/if}
			</p>
		{/if}
	{/if}
</div>
