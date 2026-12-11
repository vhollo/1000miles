/**
 * Whether any dialog (`Modal.svelte`) is open right now.
 *
 * A modal is `fixed inset-0 z-50`, so its backdrop covers the whole viewport —
 * the board and the screen's own header alike. The header's back control stayed
 * visible through the translucent backdrop while taking no taps, which reads as
 * the button being broken. Chrome that a modal covers asks `modals.any` and
 * takes itself out of reach while one is open; the modal carries its own way
 * out (the scoreboard's "Home", the Coup Fourré prompt's two answers).
 *
 * `Modal.svelte` is the only writer. It counts instead of holding a boolean so
 * that, with two modals open at once, the first one to close cannot clear the
 * flag while the second is still on screen.
 *
 * The count itself is a plain field and only the derived flag is `$state`, on
 * purpose: `Modal.svelte` calls `opened()` from inside an `$effect`, and an
 * effect that both reads and writes the same reactive value re-triggers itself
 * until Svelte aborts it with `effect_update_depth_exceeded`. Writing a value
 * the effect never reads is safe. Keep `#count` non-reactive.
 */
class Modals {
	#count = 0;
	#any = $state(false);

	/** True while at least one modal is on screen. */
	get any(): boolean {
		return this.#any;
	}

	opened(): void {
		this.#count += 1;
		this.#any = true;
	}

	closed(): void {
		this.#count = Math.max(0, this.#count - 1);
		this.#any = this.#count > 0;
	}
}

export const modals = new Modals();
