/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { MarkdownError } from '../src/entities/MarkdownError.js';
import { scanMarkdown } from '../src/domain/parse.js';

const options = { headingLevels: { min: 2, max: 3 } };
const RATIO = 2.2;
const WALL_MS = 2000;

/** An input of roughly `size` characters and, when it must throw, the position it throws at. */
type Case = { name: string; build: (size: number) => { body: string; line?: number; column?: number } };

/** `unit` repeated until the body is at least `size` long. */
const repeat = (unit: string, size: number) => unit.repeat(Math.ceil(size / unit.length));

const CASES: Case[] = [
	{ name: 'code spans', build: (size) => ({ body: repeat('`a` ', size) }) },
	{ name: 'links', build: (size) => ({ body: repeat('[a](b) ', size) }) },
	{
		name: 'balanced emphasis and code, then an unclosed [',
		build: (size) => {
			const body = repeat('*a* `b` ', size) + '[';
			return { body, line: 1, column: body.length };
		}
	},
	{
		name: 'strong pairs, then an unclosed **',
		build: (size) => {
			const body = repeat('a **b** ', size) + '**';
			return { body, line: 1, column: body.length - 1 };
		}
	},
	{
		name: 'plain lines, then an unclosed fence',
		build: (size) => {
			const lines = Math.ceil(size / 10);
			const body = 'plain text\n'.repeat(lines) + '```';
			return { body, line: lines + 1, column: 1 };
		}
	}
];

function measure(build: Case['build'], size: number): { steps: number; ms: number; length: number } {
	const { body, line, column } = build(size);
	let steps = 0;
	const started = performance.now();
	let error: unknown = null;
	try {
		scanMarkdown(body, 'perf.md', 1, options, () => {
			steps++;
		});
	} catch (caught) {
		error = caught;
	}
	const ms = performance.now() - started;
	if (line === undefined) {
		expect(error).toBeNull();
		expect(steps).toBeGreaterThanOrEqual(body.length);
	} else {
		expect(error).toBeInstanceOf(MarkdownError);
		expect([(error as MarkdownError).line, (error as MarkdownError).column]).toEqual([line, column]);
	}
	return { steps, ms, length: body.length };
}

describe('parse time is linear', () => {
	it.each(CASES.map((c) => [c.name, c] as const))('%s', (_, { build }) => {
		const small = measure(build, 50_000);
		const large = measure(build, 100_000);
		expect(large.steps).toBeLessThanOrEqual(small.steps * RATIO);
		expect(large.ms).toBeLessThan(WALL_MS);
	});

	it('scans 10,000 lines before the unclosed fence', () => {
		const lines = 10_000;
		let steps = 0;
		expect(() =>
			scanMarkdown('plain text\n'.repeat(lines) + '```', 'perf.md', 1, options, () => {
				steps++;
			})
		).toThrow(MarkdownError);
		expect(steps).toBeGreaterThanOrEqual(lines);
	});

	it('runs `a **b** ` 10,000 times before the unclosed **', () => {
		const body = 'a **b** '.repeat(10_000) + '**';
		let steps = 0;
		let error: unknown = null;
		try {
			scanMarkdown(body, 'perf.md', 1, options, () => {
				steps++;
			});
		} catch (caught) {
			error = caught;
		}
		expect([(error as MarkdownError).line, (error as MarkdownError).column]).toEqual([1, body.length - 1]);
		expect(steps).toBeGreaterThanOrEqual(body.length - 2);
	});
});
