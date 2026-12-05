import type { Handle } from '@sveltejs/kit';

/**
 * Every `/api/*` response says `cache-control: no-store`.
 *
 * It is set here, on the response itself, because the `[[headers]]` rule for
 * `/api/*` in `netlify.toml` applies to what the CDN serves and does not
 * override a header the `sveltekit-render` function has already set — which is
 * every one of these endpoints. In production those responses were arriving as
 * `no-cache` instead, and that rule had no effect on them.
 *
 * `no-store` rather than `no-cache`, for two reasons that both matter most to
 * an installed app:
 *
 * - **The host polls one unchanging URL.** Waiting for someone to join reads
 *   `GET /api/signal?code=1234` over and over. `no-cache` lets a cache keep
 *   that response and, with no validator on it, "revalidate" is the only thing
 *   standing between the host and a stored copy of the room as it was before
 *   anyone answered. An installed app lives for days in one page, so a cache
 *   that starts handing back the first read never gets cleared by a reload.
 *   `no-store` keeps the copy from existing in the first place.
 * - **Some of this should not be written to disk.** An SDP blob carries both
 *   players' local and public IP addresses, and `/api/ice` carries TURN
 *   credentials. `no-cache` permits storing them in the browser's HTTP cache;
 *   `no-store` does not.
 *
 * Nothing is lost offline: these endpoints are live server state and are no
 * use without a network, which is why the service worker passes `/api/`
 * straight through rather than caching it. That is a separate matter — the
 * Cache Storage API ignores `cache-control` entirely, so the worker has to
 * refuse on its own, and it does.
 */
export const handle: Handle = async ({ event, resolve }) => {
	const response = await resolve(event);
	if (event.url.pathname.startsWith('/api/')) {
		response.headers.set('cache-control', 'no-store');
	}
	return response;
};
