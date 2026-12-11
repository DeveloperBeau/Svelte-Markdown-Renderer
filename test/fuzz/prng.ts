/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Seeds every fuzz test always runs. A random seed is added on top unless FUZZ_FIXED_ONLY=1. */
export const FIXED_SEEDS: readonly number[] = [1, 2, 3, 0xc0ffee, 0xdeadbeef, 1576477447];

export type Random = () => number;
type Env = Record<string, string | undefined>;

/** A seeded generator (mulberry32) returning floats in [0, 1). */
export function prng(seed: number): Random {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function fixedOnly(env: Env): boolean {
	return env.FUZZ_FIXED_ONLY === '1';
}

/** The seeds to run: the fixed ones, plus one random seed unless FUZZ_FIXED_ONLY=1. */
export function fuzzSeeds(env: Env = process.env, random: () => number = Math.random): number[] {
	return fixedOnly(env) ? [...FIXED_SEEDS] : [...FIXED_SEEDS, Math.floor(random() * 2 ** 32)];
}

/** Iterations per seed: 200 normally, 50 when FUZZ_FIXED_ONLY=1 so mutation runs stay fast. */
export function fuzzIterations(env: Env = process.env): number {
	return fixedOnly(env) ? 50 : 200;
}

/** A uniformly chosen element. */
export function pick<T>(next: Random, list: readonly T[]): T {
	return list[Math.floor(next() * list.length)] as T;
}

/** Runs `body` once per iteration; a failure is rethrown with the seed and iteration, so it can be replayed. */
export function runSeeded(seed: number, iterations: number, body: (next: Random, iteration: number) => void): void {
	const next = prng(seed);
	for (let i = 0; i < iterations; i++) {
		try {
			body(next, i);
		} catch (error) {
			throw new Error(`fuzz failure: seed ${seed}, iteration ${i}`, { cause: error });
		}
	}
}
