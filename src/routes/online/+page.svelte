<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { base } from '$app/paths';
	import { game } from '$lib/stores/game.svelte';
	import { invites } from '$lib/stores/invite.svelte';
	import { extractCode } from '$lib/net/codec';
	import { prefetchIceServers } from '$lib/net/ice';
	import { readInviteHash, yieldsTo, type Invite } from '$lib/net/invite';
	import { SignalError } from '$lib/net/signal';
	import { partners } from '$lib/partners/store.svelte';
	import { fetchWaiting, sendInvite } from '$lib/push/client';
	import type { Partner } from '$lib/partners/types';
	import BackButton from '$lib/components/BackButton.svelte';
	import SignalExchange from '$lib/components/SignalExchange.svelte';
	import QrCode from '$lib/components/QrCode.svelte';
	import QrScanner from '$lib/components/QrScanner.svelte';
	import PartnerList from '$lib/components/PartnerList.svelte';
	import NicknamePrompt from '$lib/components/NicknamePrompt.svelte';
	import PushToggle from '$lib/components/PushToggle.svelte';
	import Lobby from '$lib/components/Lobby.svelte';

	/**
	 * Four screens, not seven. `table` is "we are waiting for someone here",
	 * whether that someone was invited by notification, is being read the code
	 * over the phone, or is about to scan it. `join` is the one way in: a field
	 * that takes a code or a pasted link, and a camera. `direct` is the
	 * no-server fallback, reached from inside the other two rather than offered
	 * as a third kind of game.
	 */
	type Mode = 'menu' | 'table' | 'join' | 'direct';
	let mode = $state<Mode>('menu');

	/**
	 * How often a host waiting on an invitation re-checks whether that same
	 * partner has opened a room too. Covers the one case the notifications
	 * can't: we invited each other at the same moment and their invitation
	 * never reached us.
	 */
	const MUTUAL_CHECK_MS = 15_000;

	/**
	 * Least time between two "who has a table open for us?" calls. The check
	 * runs on every `visibilitychange`, and switching between two apps a few
	 * times should not mean a function call each way.
	 */
	const WAITING_FLOOR_MS = 10_000;
	let lastWaitingCheck = 0;

	let roomCode = $state(''); // our own 4-digit code, while a table is open
	let joinCode = $state(''); // what is typed, pasted or scanned on the join screen
	let busy = $state(false);
	let error = $state<string | null>(null);

	// direct (no-server) pairing: only two halves of one exchange remain
	let directStep = $state<'host' | 'guest'>('host');
	let offerCode = $state('');
	let answerCode = $state('');
	let pasteValue = $state('');
	let origin = $state('');
	let shared = $state(false);

	/** The partner this table was opened for, if it was opened for anyone. */
	let invitee = $state<Partner | null>(null);
	let inviteExpiresAt = $state(0);
	let now = $state(Date.now());
	/** Set when a pushed invite turns out to have expired, so we can offer to invite back. */
	let expiredFrom = $state<string | null>(null);
	/** Who we are joining, while that is happening. */
	let joiningName = $state<string | null>(null);
	/** Set when that partner invited us at the same moment and will join us here. */
	let mutualWith = $state<string | null>(null);
	/** Rooms partners already have open for us: peerId → room code. */
	let waitingRooms = $state(new Map<string, string>());

	/** Asking for a nickname first, then running whatever they were trying to do. */
	let pendingAction = $state<(() => void) | null>(null);

	onMount(() => {
		origin = location.origin;
		partners.load();
		// Fetch the ICE configuration now, while the player is still reading the
		// screen, so tapping "Open a table" doesn't start with a round trip.
		prefetchIceServers();

		const hash = new URLSearchParams(location.hash.slice(1));
		const direct = hash.get('j');
		const invite = readInviteHash(location.hash);
		if (direct || invite) history.replaceState(null, '', location.pathname);

		if (direct) {
			mode = 'direct';
			void directJoin(direct);
		} else if (invite) {
			// The app was opened by tapping a partner's notification, or by
			// scanning the QR on their table. Everything that joins a room goes
			// through the same place, so hand it over.
			invites.offer(invite);
		}

		// Someone may have invited us while the app was shut, or we may have
		// swiped the notification away. Asking means no code has to be typed.
		void checkWaiting();
		const onVisible = () => {
			if (document.visibilityState === 'visible') void checkWaiting();
		};
		document.addEventListener('visibilitychange', onVisible);

		const tick = setInterval(() => (now = Date.now()), 1000);
		return () => {
			clearInterval(tick);
			document.removeEventListener('visibilitychange', onVisible);
		};
	});

	// An invitation can land at any moment — tapped from a notification, or
	// handed over by the root layout while this page is the one already open.
	$effect(() => {
		if (!invites.incoming) return;
		const invite = invites.take();
		// `acceptInvite` reads plenty of state of its own; it is answering an
		// event, not deriving anything, so keep it out of this effect's
		// dependencies.
		if (invite) untrack(() => void acceptInvite(invite));
	});

	// While we wait at a table we opened for one particular partner, keep an eye
	// out for a room of their own (see `MUTUAL_CHECK_MS`).
	$effect(() => {
		if (mode !== 'table' || !invitee || game.connected) return;
		const partner = invitee;
		const timer = setInterval(() => void checkMutual(partner), MUTUAL_CHECK_MS);
		return () => clearInterval(timer);
	});

	// Both peers head for the board once the host leaves the lobby.
	$effect(() => {
		if (game.started) goto(`${base}/play`);
	});
	// A host on a build from before the lobby existed deals and plays immediately;
	// it never says hello, so state arriving with no greeting means: follow them.
	$effect(() => {
		if (game.connected && game.state && game.namesSettled && !game.peer && !game.started) {
			game.started = true;
		}
	});
	// Surface connection errors raised by the store (e.g. nobody joined).
	$effect(() => {
		if (game.netError) {
			error = game.netError;
			busy = false;
		}
	});

	/** Run `action`, asking for a nickname first if we don't have one yet. */
	function withName(action: () => void) {
		if (partners.hasName) action();
		else pendingAction = action;
	}

	/* ---- opening a table ---- */

	/**
	 * Open a table and wait at it. The same screen serves all three ways
	 * someone arrives: a notification we send here, four digits read aloud, or
	 * the QR being scanned. `partner` is only who we are notifying.
	 */
	async function openTable(partner: Partner | null) {
		mode = 'table';
		busy = true;
		error = null;
		roomCode = '';
		invitee = partner;
		mutualWith = null;
		shared = false;

		try {
			const room = await game.hostRoom();
			roomCode = room.code;
			inviteExpiresAt = room.expiresAt;
		} catch (e) {
			// A 500 from the broker is not something the player can fix by
			// checking their connection, and sending them to look at it is
			// worse than saying nothing. Phone-to-phone pairing needs no
			// server at all, and its link is already under this panel.
			error =
				e instanceof SignalError && e.serverFault
					? "The table server isn't answering right now — pair phone to phone below, or try again in a moment."
					: 'Could not open a table. Are you online?';
			busy = false;
			return;
		}

		if (partner?.theirToken) {
			const result = await sendInvite(partner.theirToken, roomCode);
			if (result === 'gone') {
				// They turned notifications off, or the subscription died.
				partners.patch(partner.peerId, { theirToken: null });
				error = `${partner.name} isn't receiving notifications any more — give them the code below.`;
			} else if (result === 'rate-limited') {
				error = `You've just invited ${partner.name}. Give them a moment.`;
			} else if (result !== 'ok') {
				error = `Couldn't send the invitation — give ${partner.name} the code below.`;
			}
		}
		busy = false;
	}

	/**
	 * Invite a saved partner. They may already have a table open for us — their
	 * notification could have been swiped away, or we could both be reaching for
	 * the phone at the same moment. Joining theirs beats opening a second table
	 * nobody is watching, and costs neither of us a code.
	 */
	async function invitePartner(partner: Partner) {
		busy = true;
		error = null;
		invitee = partner;
		if (partner.ourToken) {
			const open = (await fetchWaiting([partner.ourToken])).get(partner.ourToken);
			if (open) {
				await joinInvited(partner.name, open);
				return;
			}
		}
		await openTable(partner);
	}

	/* ---- joining ---- */

	async function joinRoomCode(code: string): Promise<boolean> {
		busy = true;
		error = null;
		try {
			await game.joinRoom(code);
			return true; // success shows the lobby via `game.connected`
		} catch (e) {
			const message = e instanceof Error ? e.message : 'Could not join that table.';
			error = expiredFrom
				? `${expiredFrom}'s invitation has expired — their table has closed.`
				: message;
			busy = false;
			return false;
		}
	}

	/**
	 * One way in, whatever was typed, pasted or scanned. `extractCode` already
	 * understands a bare code, a `#c=` table link, the direct-pairing `#j=` and
	 * `#a=` blobs and full share links, so what comes out of it decides which
	 * kind of pairing this is: four digits mean a room, anything longer is the
	 * other phone's offer.
	 */
	async function submitJoin(raw: string) {
		const text = raw.trim();
		if (!text) return;
		joinCode = text;

		const invite = text.includes('#') ? readInviteHash(text.slice(text.indexOf('#'))) : null;
		if (invite) {
			// A scanned table link carries the host's name as well as the code.
			joiningName = invite.from;
			await joinRoomCode(invite.code);
			return;
		}

		const code = extractCode(text);
		if (/^\d{4}$/.test(code)) {
			joiningName = null;
			await joinRoomCode(code);
			return;
		}
		mode = 'direct';
		await directJoin(text);
	}

	/** Join the table a partner opened for us, giving up any table of our own. */
	async function joinInvited(name: string, code: string) {
		expiredFrom = name; // so a table that has closed can offer to invite back
		joiningName = name;
		mutualWith = null;
		mode = 'join';
		game.clear();
		if (await joinRoomCode(code)) {
			// We are in. Nothing has expired, so the error banner must not go on
			// offering to invite them back after some later, unrelated failure.
			expiredFrom = null;
			return;
		}
		// The error banner says what happened. Whatever we thought was open for
		// us clearly isn't, so ask again rather than offering it a second time.
		mode = 'menu';
		joiningName = null;
		waitingRooms = new Map();
		void checkWaiting(true);
	}

	/**
	 * Act on an invitation, from wherever it reached us.
	 *
	 * The one thing that needs deciding is a mutual invitation: we have a table
	 * open for the very partner who is now inviting us, so there are two tables
	 * and nobody at either. `yieldsTo` picks the side that gives its own up, and
	 * picks the same side on both phones.
	 */
	async function acceptInvite(invite: Invite) {
		const partner = partners.list.find((p) => p.name === invite.from);

		if (
			mode === 'table' &&
			invitee &&
			partner &&
			partner.peerId === invitee.peerId &&
			!game.connected &&
			!yieldsTo(partners.identity.peerId, partner.peerId)
		) {
			mutualWith = partner.name; // we keep this table; they are on their way
			return;
		}

		await joinInvited(invite.from, invite.code);
	}

	/** Ask which partners have a table open for us right now. */
	async function checkWaiting(force = false) {
		if (!force && Date.now() - lastWaitingCheck < WAITING_FLOOR_MS) return;
		lastWaitingCheck = Date.now();
		const mine = partners.list.filter((p) => p.ourToken);
		const open = await fetchWaiting(mine.map((p) => p.ourToken!));
		if (open.size === 0 && waitingRooms.size === 0) return;
		waitingRooms = new Map(
			mine
				.filter((p) => open.has(p.ourToken!))
				.map((p) => [p.peerId, open.get(p.ourToken!)!] as const)
		);
	}

	/**
	 * We invited `partner` and are waiting. If they opened a table for us too,
	 * one of us has to come over rather than both sitting and waiting.
	 */
	async function checkMutual(partner: Partner) {
		if (!partner.ourToken || game.connected) return;
		const open = (await fetchWaiting([partner.ourToken])).get(partner.ourToken);
		if (!open || game.connected || mode !== 'table') return;
		if (yieldsTo(partners.identity.peerId, partner.peerId)) {
			await joinInvited(partner.name, open);
		} else {
			mutualWith = partner.name;
		}
	}

	/** Offer to flip an expired invitation around. */
	function inviteBack() {
		const partner = partners.list.find((p) => p.name === expiredFrom && p.theirToken);
		expiredFrom = null;
		error = null;
		if (partner) withName(() => void invitePartner(partner));
		else mode = 'menu';
	}

	/* ---- direct pairing, with no server in the middle ---- */

	function shareLink(key: 'j' | 'a', code: string): string {
		return origin ? `${origin}${base}/online#${key}=${code}` : '';
	}
	/** The link behind the QR on an open table: scanning it joins this room. */
	let tableLink = $derived(
		origin && roomCode
			? `${origin}${base}/online#c=${roomCode}&n=${encodeURIComponent(partners.identity.name)}`
			: ''
	);

	/** Hand the table link to whatever the phone offers — share sheet or clipboard. */
	async function shareTable() {
		if (!tableLink) return;
		try {
			if (navigator.share) {
				await navigator.share({ title: 'Mille Bornes', text: 'Join my game!', url: tableLink });
				return;
			}
			await navigator.clipboard.writeText(tableLink);
			shared = true;
			setTimeout(() => (shared = false), 1500);
		} catch {
			/* cancelled, or no clipboard — the code and QR are both still there */
		}
	}

	/** Give this table up and pair phone to phone instead. */
	async function pairDirect() {
		game.clear();
		mode = 'direct';
		directStep = 'host';
		busy = true;
		error = null;
		offerCode = '';
		try {
			offerCode = await game.beginHost();
		} catch {
			error = 'Could not start pairing.';
		}
		busy = false;
	}
	async function directJoin(invite: string) {
		directStep = 'guest';
		busy = true;
		error = null;
		answerCode = '';
		try {
			answerCode = await game.beginGuest(invite);
		} catch {
			error = "Couldn't read that invite. Scan the code on their screen, or paste it.";
			mode = 'join';
		}
		busy = false;
	}
	async function directConnect(reply: string) {
		busy = true;
		error = null;
		try {
			await game.submitAnswer(reply);
		} catch {
			error = "Couldn't read that reply.";
		}
		busy = false;
	}

	/**
	 * Try the same thing again after it failed. The store marks what is worth
	 * retrying (`game.canRetry`); `game.clear()` closes the connection that did
	 * not work before a new one is built, so nothing is left running.
	 */
	async function retry() {
		error = null;
		const again = mode;
		const partner = invitee;
		const code = joinCode;
		game.clear();
		if (again === 'table') await openTable(partner);
		else if (again === 'join') await submitJoin(code);
		else mode = 'menu';
	}

	/** Back out of whatever is open, to the menu or out of the page. */
	function back() {
		if (mode === 'menu' || game.connected) {
			game.clear();
			goto(`${base}/`);
			return;
		}
		game.clear();
		mode = 'menu';
		error = null;
		busy = false;
		roomCode = '';
		joinCode = '';
		joiningName = null;
		invitee = null;
		expiredFrom = null;
	}

	let minutesLeft = $derived(Math.max(0, Math.ceil((inviteExpiresAt - now) / 60_000)));
	let inLobby = $derived(game.connected && !game.started);
</script>

<svelte:head>
	<title>Play online — Mille Bornes</title>
</svelte:head>

<NicknamePrompt
	open={pendingAction !== null}
	onsave={() => {
		const action = pendingAction;
		pendingAction = null;
		// Re-sync the identity the store greets peers with.
		game.identity = { peerId: partners.identity.peerId, name: partners.identity.name };
		action?.();
	}}
/>

<main class="safe-top safe-bottom mx-auto flex min-h-[100dvh] max-w-md flex-col px-5 pb-6">
	<BackButton onclick={back} class="-ml-1 self-start" />
	<h1 class="mt-3 font-display text-3xl font-black text-white">Play online</h1>

	{#if error}
		<p class="mt-3 rounded-xl bg-red-900/60 px-3 py-2 text-sm font-semibold text-red-200 ring-1 ring-red-500/40">
			{error}
			{#if expiredFrom}
				<button onclick={inviteBack} class="mt-1 block font-black text-white underline">
					Invite {expiredFrom} instead
				</button>
			{/if}
			{#if game.canRetry}
				<button onclick={() => void retry()} class="mt-1 block font-black text-white underline">
					Try again
				</button>
			{/if}
		</p>
	{/if}

	{#if game.netNotice && !error}
		<p class="mt-3 rounded-xl bg-white/10 px-3 py-2 text-sm font-semibold text-white/70">
			{game.netNotice}
		</p>
	{/if}

	<div class="mt-6 flex flex-1 flex-col gap-4">
		{#if inLobby}
			<Lobby />
		{:else if mode === 'menu'}
			{#if partners.list.length > 0}
				<div>
					<p class="mb-2 font-display text-[0.65rem] font-bold uppercase tracking-widest text-white/35">
						Your partners
					</p>
					<PartnerList
						oninvite={(p) => withName(() => void invitePartner(p))}
						onjoin={(p, code) => withName(() => void joinInvited(p.name, code))}
						waiting={waitingRooms}
						busyPeerId={busy ? invitee?.peerId ?? null : null}
					/>
				</div>
				<div class="rounded-2xl border-2 border-white/15 bg-white/5 p-3 backdrop-blur-sm">
					<PushToggle />
				</div>
			{/if}

			<button
				onclick={() => withName(() => void openTable(null))}
				class="rounded-xl border-2 border-blue-400 bg-mb-blue px-5 py-5 text-left font-display text-lg font-black text-white shadow-[0_5px_0_#102f6e] transition active:translate-y-1 active:shadow-none"
			>
				📡 Open a table
				<span class="block text-sm font-semibold opacity-80">
					They scan, tap a notification, or type four digits
				</span>
			</button>
			<button
				onclick={() =>
					withName(() => {
						mode = 'join';
						error = null;
						joinCode = '';
						joiningName = null;
						expiredFrom = null;
					})}
				class="rounded-xl border-2 border-red-400 bg-mb-red px-5 py-5 text-left font-display text-lg font-black text-white shadow-[0_5px_0_#9b0f0f] transition active:translate-y-1 active:shadow-none"
			>
				🔢 Join a table
				<span class="block text-sm font-semibold opacity-80">Scan their code, or type it in</span>
			</button>

			{#if partners.hasName}
				<button
					onclick={() => (pendingAction = () => {})}
					class="self-center text-xs font-bold text-white/40 underline"
				>
					You're {partners.identity.name} — change
				</button>
			{/if}
		{:else if mode === 'table'}
			{#if !roomCode && !error}
				<p class="font-display font-bold text-white/60">Opening a table…</p>
			{:else if roomCode}
				<div class="rounded-2xl border-2 border-white/20 bg-white/10 p-5 text-center backdrop-blur-sm shadow-[0_4px_24px_rgba(0,0,0,0.3)]">
					<p class="font-display text-sm font-bold uppercase tracking-widest text-white/50">
						{invitee ? `Invited ${invitee.name}` : 'Your table'}
					</p>
					<p class="my-1 font-display text-6xl font-black tracking-[0.2em] text-white tabular-nums drop-shadow-[0_2px_0_rgba(0,0,0,0.4)]">
						{roomCode}
					</p>
					{#if tableLink}
						<div class="mt-3 flex justify-center">
							<QrCode value={tableLink} alt="QR code that joins this table" />
						</div>
						<p class="mt-2 text-sm text-white/50">
							They can scan this, or type the four digits.
						</p>
						<button
							onclick={shareTable}
							class="mt-3 w-full rounded-xl border-2 border-blue-400 bg-mb-blue px-3 py-2.5 font-display font-bold text-white shadow-[0_3px_0_#102f6e] transition active:translate-y-0.5 active:shadow-none"
						>
							{shared ? '✓ Link copied' : '📤 Send the link'}
						</button>
					{/if}
					<p class="mt-3 text-xs text-white/40">
						{minutesLeft > 0
							? `Open for ${minutesLeft} more minute${minutesLeft === 1 ? '' : 's'}`
							: 'This table has closed'}
					</p>
				</div>

				{#if mutualWith}
					<p class="rounded-xl bg-white/10 px-3 py-2 text-sm font-semibold text-white/70">
						{mutualWith} invited you at the same moment — they're joining this table, so there's
						nothing to type.
					</p>
				{/if}

				<div class="flex items-center justify-center gap-2 text-white/50">
					<span class="h-3 w-3 animate-ping rounded-full bg-amber-400"></span>
					<span class="font-display font-bold">
						Waiting for {invitee ? invitee.name : 'someone to join'}…
					</span>
				</div>

			{/if}

			<!-- Outside the block above on purpose: when opening a table fails,
			     this is the one thing still worth offering, and a table that
			     could not be opened is usually a phone with no internet. -->
			<button
				onclick={() => void pairDirect()}
				class="self-center text-xs font-bold text-white/45 underline"
			>
				No internet? Pair phone to phone
			</button>
		{:else if mode === 'join'}
			{#if busy}
				<div class="rounded-2xl border-2 border-white/20 bg-white/10 p-6 text-center backdrop-blur-sm shadow-[0_4px_24px_rgba(0,0,0,0.3)]">
					<p class="font-display text-sm font-bold uppercase tracking-widest text-white/50">
						Joining
					</p>
					<p class="mt-1 font-display text-3xl font-black text-white">
						{joiningName ?? 'their table'}
					</p>
				</div>
				<div class="flex items-center justify-center gap-2 text-white/50">
					<span class="h-3 w-3 animate-ping rounded-full bg-amber-400"></span>
					<span class="font-display font-bold">Connecting…</span>
				</div>
			{:else}
				<div class="rounded-2xl border-2 border-white/20 bg-white/10 p-4 backdrop-blur-sm">
					<p class="mb-2 font-display text-sm font-black text-white">Scan their code</p>
					<QrScanner
						onscan={(v) => void submitJoin(v)}
						hint="Point the camera at the code on their screen."
					/>
				</div>
				<div class="rounded-2xl border-2 border-white/20 bg-white/10 p-4 backdrop-blur-sm">
					<label for="code" class="font-display text-sm font-black text-white">
						Or type the four digits
					</label>
					<input
						id="code"
						bind:value={joinCode}
						inputmode="numeric"
						placeholder="1234"
						class="mt-2 w-full rounded-xl bg-white/90 py-3 text-center font-display text-4xl font-black tracking-[0.3em] tabular-nums text-asphalt outline-none ring-amber-300 focus:ring-2"
					/>
					<button
						onclick={() => withName(() => void submitJoin(joinCode))}
						disabled={joinCode.trim().length < 4}
						class="mt-3 w-full rounded-xl border-2 border-red-400 bg-mb-red px-4 py-3 font-display font-black text-white shadow-[0_4px_0_#9b0f0f] transition active:translate-y-0.5 active:shadow-none disabled:border-gray-500 disabled:bg-gray-500 disabled:shadow-none"
					>
						Join
					</button>
					<p class="mt-2 text-xs text-white/40">
						A pasted link works here too, including one from a phone-to-phone pairing.
					</p>
				</div>
			{/if}
		{:else if mode === 'direct'}
			{#if directStep === 'host'}
				{#if !offerCode}
					<p class="font-display font-bold text-white/60">Generating the pairing code…</p>
				{:else}
					<p class="rounded-xl bg-amber-400/10 px-3 py-2 text-xs text-amber-200/80 ring-1 ring-amber-300/25">
						Phone to phone, with no server in between. With no internet at all, both phones need
						this app <strong>already installed</strong> — otherwise the second one has nothing to
						load.
					</p>
					<SignalExchange
						code={offerCode}
						link={shareLink('j', offerCode)}
						label="1 · Let your friend scan this"
						hint="No camera? “Send instead” shares the link — AirDrop and Nearby Share both work with no internet."
					/>
					<div class="rounded-xl border-2 border-white/20 bg-white/10 p-3 backdrop-blur-sm">
						<p class="mb-2 font-display text-sm font-black text-white">2 · Scan their reply</p>
						<QrScanner onscan={(v) => directConnect(v)} />
						<details class="mt-2">
							<summary class="cursor-pointer text-xs font-bold text-white/40">
								Paste the reply instead
							</summary>
							<textarea
								bind:value={pasteValue}
								rows="3"
								placeholder="Paste the reply code or link…"
								class="mt-2 w-full rounded-xl bg-white/90 p-2 font-mono text-xs text-asphalt outline-none ring-amber-300 focus:ring-2"
							></textarea>
							<button
								onclick={() => directConnect(pasteValue)}
								disabled={busy || !pasteValue.trim()}
								class="mt-2 w-full rounded-xl border-2 border-green-400 bg-mb-green px-3 py-2.5 font-display font-black text-white shadow-[0_3px_0_#145a14] transition active:translate-y-0.5 active:shadow-none disabled:border-gray-500 disabled:bg-gray-500 disabled:shadow-none"
							>
								{busy ? 'Connecting…' : 'Connect'}
							</button>
						</details>
					</div>
				{/if}
			{:else if !answerCode}
				<p class="font-display font-bold text-white/60">Generating reply…</p>
			{:else}
				<SignalExchange
					code={answerCode}
					link={shareLink('a', answerCode)}
					label="Now let the host scan this"
					hint="They scan it to finish connecting."
				/>
				<div class="flex items-center justify-center gap-2 text-white/50">
					<span class="h-3 w-3 animate-ping rounded-full bg-amber-400"></span>
					<span class="font-display font-bold">Waiting for the host…</span>
				</div>
			{/if}
		{/if}
	</div>
</main>
