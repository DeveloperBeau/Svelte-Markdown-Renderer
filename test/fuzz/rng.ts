/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Random } from './prng.js';

/** Helpers over the seeded generator in `prng.ts`, which stays the one source of randomness. */

/** An integer in [0, max). */
export function int(next: Random, max: number): number {
	return Math.floor(next() * max);
}

/** An integer in [min, max]. */
export function between(next: Random, min: number, max: number): number {
	return min + int(next, max - min + 1);
}

/** True one time in `n`. */
export function oneIn(next: Random, n: number): boolean {
	return int(next, n) === 0;
}

/** Between `min` and `max` values made by `make`. */
export function some<T>(next: Random, min: number, max: number, make: () => T): T[] {
	return Array.from({ length: between(next, min, max) }, make);
}
