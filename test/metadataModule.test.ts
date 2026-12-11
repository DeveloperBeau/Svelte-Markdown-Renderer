/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { MarkdownError } from '../src/entities/MarkdownError.js';
import type { FrontmatterFields, MarkdownOptions } from '../src/entities/options.js';
import { isMarkdownError, shown } from '../src/domain/errors.js';
import { frontmatterMetadata, metadataModule } from '../src/domain/metadataModule.js';

const FILE = '/site/post.md';
const OPTIONS: MarkdownOptions = { include: '**/*.md' };

function thrown(run: () => unknown): unknown {
	try {
		run();
	} catch (error) {
		return error;
	}
	throw new Error('Expected a throw, but nothing was thrown.');
}

/** Evaluates a metadata module's text and returns its `metadata`. */
function evaluate(code: string): unknown {
	expect(code.startsWith('export const metadata = ')).toBe(true);
	return new Function(code.replace('export const metadata = ', 'return '))();
}

describe('metadataModule: the four combinations', () => {
	it('gives {} with no frontmatter and no validator', () => {
		expect(metadataModule('# Not parsed\n\n<div>', FILE, OPTIONS)).toBe('export const metadata = {};');
	});

	it('gives the raw strings in source order with frontmatter and no validator', () => {
		const source = '---\ntitle: "A post"\ndate: 2026-12-12\n---\n# Body is never parsed';
		expect(metadataModule(source, FILE, OPTIONS)).toBe('export const metadata = {"title":"A post","date":"2026-12-12"};');
	});

	it('passes an empty Map and the file to the validator when there is no frontmatter', () => {
		const calls: [FrontmatterFields, string][] = [];
		const frontmatter = (fields: FrontmatterFields, file: string) => {
			calls.push([fields, file]);
			return { count: fields.size };
		};
		expect(metadataModule('Body', FILE, { ...OPTIONS, frontmatter })).toBe('export const metadata = {"count":0};');
		expect(calls).toEqual([[new Map(), FILE]]);
	});

	it('passes the fields Map to the validator and uses its return value', () => {
		const frontmatter = (fields: FrontmatterFields) => ({ title: fields.get('title'), list: [1, true, null] });
		expect(evaluate(metadataModule('---\ntitle: T\n---\n', FILE, { ...OPTIONS, frontmatter }))).toEqual({
			title: { value: 'T', line: 2 },
			list: [1, true, null]
		});
	});
});

describe('metadataModule: output', () => {
	it('escapes text that could end a script or open markup', () => {
		const code = metadataModule('---\ntitle: </script><!-- & \u2028x\n---\n', FILE, OPTIONS);
		expect(code).toBe('export const metadata = {"title":"\\u003c/script\\u003e\\u003c!-- \\u0026 \\u2028x"};');
		expect(evaluate(code)).toEqual({ title: '</script><!-- & \u2028x' });
	});

	it('rejects a reserved key at its line instead of losing it', () => {
		for (const key of ['__proto__', 'constructor', 'prototype']) {
			const error = thrown(() => metadataModule(`---\na: 1\n${key}: x\n---\n`, FILE, OPTIONS));
			expect(error).toBeInstanceOf(MarkdownError);
			expect(error).toMatchObject({
				file: FILE,
				line: 3,
				column: 1,
				message: `Expected a frontmatter key other than "${key}", which is reserved.`
			});
		}
	});

	it('allows a reserved key when a validator turns the fields into other data', () => {
		const frontmatter = (fields: FrontmatterFields) => ({ n: fields.get('constructor')?.value });
		expect(metadataModule('---\nconstructor: x\n---\n', FILE, { ...OPTIONS, frontmatter })).toBe('export const metadata = {"n":"x"};');
	});

	it('rejects metadata that is not JSON data', () => {
		const error = thrown(() => metadataModule('a', FILE, { ...OPTIONS, frontmatter: () => ({ at: new Date(0) }) }));
		expect(error).toMatchObject({ file: FILE, line: 1, column: 1 });
		expect((error as Error).message).toContain('class instance, Map, Set or Date');
	});

	it('reports frontmatter errors at their line', () => {
		expect(thrown(() => metadataModule('---\ntitle x\n---\n', FILE, OPTIONS))).toMatchObject({ file: FILE, line: 2, column: 1 });
	});

	it('validates the options first', () => {
		const error = thrown(() => metadataModule('---\nbad\n---', FILE, { include: 1 } as unknown as MarkdownOptions));
		expect(error).toMatchObject({ file: '<options>', line: 1, column: 1 });
	});
});

describe('frontmatterMetadata: validator errors', () => {
	const fields: FrontmatterFields = new Map([['title', { value: 'x', line: 2 }]]);

	it('wraps a TypeError, a thrown string and an unshowable value at line 1, column 1', () => {
		const cases: [unknown, string][] = [
			[new TypeError('title is missing'), 'title is missing'],
			['plain text', 'plain text'],
			[
				{
					toString() {
						throw new Error('no');
					}
				},
				'a value that could not be shown'
			]
		];
		for (const [value, text] of cases) {
			const error = thrown(() =>
				frontmatterMetadata(fields, FILE, () => {
					throw value;
				})
			);
			expect(error).toBeInstanceOf(MarkdownError);
			expect(error).toMatchObject({ file: FILE, line: 1, column: 1, message: `frontmatter validator: ${text}` });
		}
	});

	it('rethrows a MarkdownError, and one from another copy of the class, unchanged', () => {
		const own = new MarkdownError(FILE, 2, 8, 'Expected a date.');
		const foreign = Object.assign(new Error('Expected a date.'), { name: 'MarkdownError', file: FILE, line: 2, column: 8 });
		for (const value of [own, foreign]) {
			expect(
				thrown(() =>
					frontmatterMetadata(fields, FILE, () => {
						throw value;
					})
				)
			).toBe(value);
		}
	});

	it('returns the raw strings without a validator, and an empty object without fields', () => {
		expect(frontmatterMetadata(fields, FILE, undefined)).toEqual({ title: 'x' });
		expect(Object.getPrototypeOf(frontmatterMetadata(fields, FILE, undefined))).toBe(Object.prototype);
		expect(frontmatterMetadata(null, FILE, undefined)).toEqual({});
	});
});

describe('isMarkdownError and shown', () => {
	it('accepts the class and a look-alike with a numeric line and column', () => {
		expect(isMarkdownError(new MarkdownError('a', 1, 1, 'm'))).toBe(true);
		expect(isMarkdownError({ name: 'MarkdownError', line: 1, column: 2 })).toBe(true);
		// An instance of the class counts even when a caller built it with a malformed position.
		expect(isMarkdownError(new MarkdownError('a', '1' as unknown as number, 1, 'm'))).toBe(true);
	});

	it('rejects anything else', () => {
		for (const value of [
			null,
			undefined,
			'MarkdownError',
			new Error('x'),
			{ name: 'MarkdownError', line: '1', column: 2 },
			{ name: 'MarkdownError', line: 1, column: '2' },
			{ name: 'MarkdownError', line: 1 },
			{ name: 'Error', line: 1, column: 2 }
		]) {
			expect(isMarkdownError(value), String(value)).toBe(false);
		}
	});

	it('shows an error by its message and anything else as text', () => {
		expect(shown(new RangeError('r'))).toBe('r');
		expect(shown(3)).toBe('3');
		expect(shown(Object.create(null))).toBe('a value that could not be shown');
	});
});
