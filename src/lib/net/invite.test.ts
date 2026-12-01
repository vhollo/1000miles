import { describe, it, expect } from 'vitest';
import { UNKNOWN_PARTNER, readInviteHash, yieldsTo } from './invite';

describe('readInviteHash', () => {
	it('reads the code and the partner name a notification carries', () => {
		expect(readInviteHash('#c=4821&n=Jo')).toEqual({ code: '4821', from: 'Jo' });
	});

	it('decodes a name with spaces and accents', () => {
		expect(readInviteHash(`#c=0007&n=${encodeURIComponent('Nagy Éva')}`)?.from).toBe('Nagy Éva');
	});

	it('falls back to a neutral name when none came along', () => {
		expect(readInviteHash('#c=1234')).toEqual({ code: '1234', from: UNKNOWN_PARTNER });
		expect(readInviteHash('#c=1234&n=%20%20')?.from).toBe(UNKNOWN_PARTNER);
	});

	it('ignores anything that is not a 4-digit room code', () => {
		expect(readInviteHash('')).toBeNull();
		expect(readInviteHash('#c=abcd')).toBeNull();
		expect(readInviteHash('#c=12345')).toBeNull();
		// The direct-pairing hashes carry SDP blobs, not room codes.
		expect(readInviteHash('#j=eJxLyS9KLVbILFZIzE1MzlAoKs1LTS7JzM9TyM1MTi3KL1EoSS0q')).toBeNull();
	});
});

describe('yieldsTo', () => {
	it('picks exactly one side, and the same one on both phones', () => {
		const a = 'aaa111';
		const b = 'bbb222';
		expect(yieldsTo(b, a)).toBe(true); // b gives up its room
		expect(yieldsTo(a, b)).toBe(false); // a keeps hosting
	});

	it('keeps hosting when the two ids are the same device', () => {
		expect(yieldsTo('same', 'same')).toBe(false);
	});
});
