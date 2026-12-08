/**
 * Getting at a Netlify Blobs store, with a stand-in for `npm run dev`.
 *
 * Two modules keep records in Netlify Blobs — the signalling rooms
 * (`net/room-store.server.ts`) and the push-invite records (`push/store.ts`) —
 * and neither works on a plain `vite dev` server: that is not the Netlify
 * runtime, so `getStore()` throws `MissingBlobsEnvironmentError` and every
 * call through it answers 500.
 *
 * `blobStore(name)` returns the real store, or — on a dev server, and only for
 * that one failure — a Map that lives as long as the dev server process. Both
 * of these must hold before the stand-in is used:
 *
 *   - `NODE_ENV` says `development`, and
 *   - the Blobs environment is genuinely absent. Running under `netlify dev`,
 *     which does provide one, still uses the real store.
 *
 * It must never be reached on Netlify. Records here live in one process, and
 * there every request may land on a different instance: a pairing would appear
 * to work and then lose its room between the offer and the answer. In
 * production the original error is rethrown instead, exactly as before.
 */

import { getStore } from '@netlify/blobs';

/** The part of a Netlify Blobs store these modules actually use. */
export interface BlobStore {
	get(key: string, opts: { type: 'json' }): Promise<unknown>;
	setJSON(
		key: string,
		value: unknown,
		opts?: { onlyIfNew?: boolean }
	): Promise<{ modified: boolean }>;
	delete(key: string): Promise<void>;
}

/**
 * One Map per store name. The real stores are separate namespaces, and keeping
 * them separate here too means a key used by both — there is none today —
 * could never have one store read the other's record.
 */
const standIns = new Map<string, BlobStore>();

function devStore(name: string): BlobStore {
	const existing = standIns.get(name);
	if (existing) return existing;

	const mem = new Map<string, string>();
	const stand: BlobStore = {
		async get(key) {
			const raw = mem.get(key);
			return raw ? JSON.parse(raw) : null;
		},
		async setJSON(key, value, opts) {
			// `onlyIfNew` is how a room code is claimed without a race, so the
			// stand-in has to report a refused write rather than swallow it.
			if (opts?.onlyIfNew && mem.has(key)) return { modified: false };
			mem.set(key, JSON.stringify(value));
			return { modified: true };
		},
		async delete(key) {
			mem.delete(key);
		}
	};
	standIns.set(name, stand);
	console.warn(
		`[${name}] Netlify Blobs is not configured — keeping records in memory for this dev ` +
			'server only. They are lost when it restarts, and this never happens in production.'
	);
	return stand;
}

/**
 * True only where we can positively see a development server — `vite dev` sets
 * `NODE_ENV` to `development`. Anything else, an unset or unexpected value
 * included, counts as production, so the stand-in is never reached by a gate
 * that merely failed to recognise where it was running.
 *
 * Read off `globalThis` rather than `process` directly: this project carries no
 * `@types/node`, and the module must keep working where there is no `process`.
 */
const inDevelopment = (): boolean =>
	(globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
		?.NODE_ENV === 'development';

/**
 * The named store. Call it per operation rather than holding the result: on
 * Netlify it is cheap, and a value held from before the environment existed
 * would be the wrong one.
 */
export function blobStore(name: string): BlobStore {
	try {
		return getStore({ name, consistency: 'strong' }) as BlobStore;
	} catch (e) {
		// Only the one failure this stands in for, and only on a dev server.
		if (!inDevelopment() || (e as Error)?.name !== 'MissingBlobsEnvironmentError') throw e;
		return devStore(name);
	}
}
