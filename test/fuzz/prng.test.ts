/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { FIXED_SEEDS, fuzzIterations, fuzzSeeds, pick, prng, runSeeded } from './prng.js';

describe('prng', () => {
	it('produces the known sequence for a seed', () => {
		const a = prng(1);
		expect([a(), a(), a()]).toEqual([0.6270739405881613, 0.002735721180215478, 0.5274470399599522]);
		const b = prng(0xdeadbeef);
		expect([b(), b(), b()]).toEqual([0.9413696140982211, 0.26719574979506433, 0.772033357527107]);
	});

	it('repeats for the same seed and differs between seeds', () => {
		const first = Array.from({ length: 5 }, prng(7));
		expect(Array.from({ length: 5 }, prng(7))).toEqual(first);
		expect(Array.from({ length: 5 }, prng(8))).not.toEqual(first);
	});

	it('stays within [0, 1)', () => {
		const next = prng(99);
		for (let i = 0; i < 1000; i++) {
			const n = next();
			expect(n).toBeGreaterThanOrEqual(0);
			expect(n).toBeLessThan(1);
		}
	});

	it('treats a seed as an unsigned 32-bit integer', () => {
		expect(prng(2 ** 32 + 5)()).toBe(prng(5)());
		expect(prng(-1)()).toBe(prng(0xffffffff)());
	});
});

describe('fuzzSeeds and fuzzIterations', () => {
	it('keeps the fixed seed list', () => {
		expect(FIXED_SEEDS).toEqual([1, 2, 3, 0xc0ffee, 0xdeadbeef, 1576477447]);
	});

	it('adds one random seed to the fixed seeds', () => {
		expect(fuzzSeeds({}, () => 0.5)).toEqual([...FIXED_SEEDS, 2 ** 31]);
		expect(fuzzIterations({})).toBe(200);
	});

	it('uses only the fixed seeds and fewer iterations when FUZZ_FIXED_ONLY=1', () => {
		expect(fuzzSeeds({ FUZZ_FIXED_ONLY: '1' }, () => 0.5)).toEqual([...FIXED_SEEDS]);
		expect(fuzzIterations({ FUZZ_FIXED_ONLY: '1' })).toBe(50);
	});

	it('only treats the value 1 as fixed-only', () => {
		expect(fuzzSeeds({ FUZZ_FIXED_ONLY: '0' }, () => 0)).toHaveLength(FIXED_SEEDS.length + 1);
		expect(fuzzIterations({ FUZZ_FIXED_ONLY: 'true' })).toBe(200);
	});

	it('reads the process environment by default', () => {
		const saved = process.env.FUZZ_FIXED_ONLY;
		try {
			process.env.FUZZ_FIXED_ONLY = '1';
			expect(fuzzSeeds()).toEqual([...FIXED_SEEDS]);
			expect(fuzzIterations()).toBe(50);
			process.env.FUZZ_FIXED_ONLY = '0';
			expect(fuzzSeeds()).toHaveLength(FIXED_SEEDS.length + 1);
			expect(fuzzIterations()).toBe(200);
			delete process.env.FUZZ_FIXED_ONLY;
			expect(fuzzSeeds()).toHaveLength(FIXED_SEEDS.length + 1);
			expect(fuzzIterations()).toBe(200);
		} finally {
			if (saved === undefined) delete process.env.FUZZ_FIXED_ONLY;
			else process.env.FUZZ_FIXED_ONLY = saved;
		}
	});

	it('uses Math.random by default for the extra seed', () => {
		const original = Math.random;
		Math.random = () => 0.25;
		try {
			expect(fuzzSeeds({}).at(-1)).toBe(2 ** 30);
		} finally {
			Math.random = original;
		}
	});

	it('draws a random seed in the 32-bit range', () => {
		const seeds = fuzzSeeds({}, () => 0.999999);
		expect(seeds.at(-1)).toBeLessThan(2 ** 32);
		expect(seeds.at(-1)).toBe(Math.floor(0.999999 * 2 ** 32));
	});
});

describe('pick', () => {
	it('chooses by the generator value', () => {
		const list = ['a', 'b', 'c', 'd'];
		expect(pick(() => 0, list)).toBe('a');
		expect(pick(() => 0.26, list)).toBe('b');
		expect(pick(() => 0.99, list)).toBe('d');
	});
});

describe('runSeeded', () => {
	it('runs every iteration with a shared generator', () => {
		const seen: number[] = [];
		const draws: number[] = [];
		runSeeded(1, 3, (next, i) => {
			seen.push(i);
			draws.push(next());
		});
		const reference = prng(1);
		expect(seen).toEqual([0, 1, 2]);
		expect(draws).toEqual([reference(), reference(), reference()]);
	});

	it('reports the seed and iteration of a failure, keeping the cause', () => {
		const boom = new Error('boom');
		let caught: unknown;
		try {
			runSeeded(42, 10, (_next, i) => {
				if (i === 4) throw boom;
			});
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(Error);
		expect((caught as Error).message).toBe('fuzz failure: seed 42, iteration 4');
		expect((caught as Error).cause).toBe(boom);
	});

	it('does nothing for zero iterations', () => {
		runSeeded(1, 0, () => {
			throw new Error('must not run');
		});
	});
});
