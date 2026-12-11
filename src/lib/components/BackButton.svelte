<script lang="ts">
	/**
	 * The one back control every screen uses: "Quit" on /play, "Back" on /rules
	 * and /online.
	 *
	 * It is a pill with a 44px minimum height rather than small text because the
	 * old controls were 20–28px tall and sat right against the iOS safe-area
	 * edge, at the very top of the screen where a thumb is least accurate — so
	 * taps aimed at them often landed on nothing and the button looked broken.
	 * 44px is Apple's minimum target size; keep it at or above that.
	 *
	 * `touch-manipulation` stops iOS from reading a second tap on it as a
	 * double-tap zoom, the same reason `Card.svelte` carries it.
	 *
	 * Pass `href` for a link, `onclick` for a button.
	 */
	let {
		href,
		onclick,
		label = 'Back',
		class: extra = ''
	}: { href?: string; onclick?: () => void; label?: string; class?: string } = $props();

	const style =
		'inline-flex min-h-11 touch-manipulation items-center rounded-full bg-white/20 px-4 ' +
		'text-sm font-bold text-white ring-1 ring-white/30 backdrop-blur-sm ' +
		'transition hover:bg-white/30 active:bg-white/35';
</script>

{#if href}
	<a {href} class="{style} {extra}">← {label}</a>
{:else}
	<button type="button" {onclick} class="{style} {extra}">← {label}</button>
{/if}
