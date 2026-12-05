import { describe, it, expect } from 'vitest';
import {
	HEARTBEAT_MS,
	STALE_AFTER_MS,
	isFatal,
	isTransient,
	liveness
} from './liveness';

const NOW = 1_000_000;

describe('liveness', () => {
	it('stays quiet while the peer has been heard from recently', () => {
		const l = liveness(NOW, NOW - 1000, true);
		expect(l.ping).toBe(false);
		expect(l.stale).toBe(false);
	});

	it('pings once the channel has gone quiet', () => {
		expect(liveness(NOW, NOW - HEARTBEAT_MS, true).ping).toBe(true);
		expect(liveness(NOW, NOW - HEARTBEAT_MS + 1, true).ping).toBe(false);
	});

	it('calls the connection stale after a long enough silence', () => {
		expect(liveness(NOW, NOW - STALE_AFTER_MS, true).stale).toBe(true);
		expect(liveness(NOW, NOW - STALE_AFTER_MS + 1, true).stale).toBe(false);
	});

	it('never calls a peer stale that has not answered a ping yet', () => {
		// A peer on a build from before `ping` existed is silent by nature; its
		// silence must not be read as a lost connection.
		const l = liveness(NOW, NOW - STALE_AFTER_MS * 10, false);
		expect(l.stale).toBe(false);
		expect(l.ping).toBe(true);
	});
});

describe('connection states', () => {
	it('treats only failed and closed as final', () => {
		expect(isFatal('failed')).toBe(true);
		expect(isFatal('closed')).toBe(true);
		expect(isFatal('connected')).toBe(false);
		expect(isFatal('connecting')).toBe(false);
		expect(isFatal('new')).toBe(false);
	});

	it('does not treat disconnected as final, because ICE can recover', () => {
		expect(isFatal('disconnected')).toBe(false);
		expect(isTransient('disconnected')).toBe(true);
		expect(isTransient('failed')).toBe(false);
	});
});
