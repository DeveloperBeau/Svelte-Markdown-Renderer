/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { MarkdownError } from '../src/entities/MarkdownError.js';
import { splitFrontmatter } from '../src/domain/frontmatter.js';
import { safeJson } from '../src/domain/safeJson.js';
import type { FrontmatterValidator } from '../src/entities/options.js';
import { fuzzIterations, fuzzSeeds, pick, runSeeded, type Random } from './fuzz/prng.js';

const FIRST = [...'abcXYZ_'];
const REST = [...'abcXYZ019_-'];
const VALUE_CHARS = [...'ab Z09:,.;!?#/\\"\'<>&-_=()[]'].concat(['café', '☃', '\u{1F600}', ': ', '\u2028', '--']);
const SPECIAL_KEYS = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf'];

const int = (next: Random, max: number) => Math.floor(next() * max);
const chars = (next: Random, pool: readonly string[], min: number, max: number) =>
	Array.from({ length: min + int(next, max - min + 1) }, () => pick(next, pool)).join('');

function key(next: Random): string {
	return pick(next, FIRST) + chars(next, REST, 0, 6);
}

type Entry = { key: string; raw: string; expected: string };

/** A valid value: properly quoted, verbatim with inner quotes, or plain (never starting with a quote). */
function entry(next: Random, used: Set<string>): Entry {
	let k = next() < 0.2 ? pick(next, SPECIAL_KEYS) : key(next);
	while (used.has(k)) k = key(next);
	used.add(k);
	const kind = next();
	if (kind < 0.4) {
		const quote = pick(next, ['"', "'"]);
		const inner = chars(next, VALUE_CHARS, 0, 8).split(quote).join('').replace(/\\/g, '\\\\');
		return { key: k, raw: `${quote}${inner}${quote}`, expected: inner };
	}
	if (kind < 0.6) {
		// Looks quoted but is not one string, so it must stay verbatim.
		const quote = pick(next, ['"', "'"]);
		const raw = `${quote}${chars(next, ['a', 'Z', '0'], 1, 4)}${quote} and ${quote}${chars(next, ['b', 'Q'], 1, 4)}${quote}`;
		return { key: k, raw, expected: raw };
	}
	const value = (chars(next, VALUE_CHARS, 1, 10) + 'x').trim().replace(/^["']/, 'q');
	return { key: k, raw: value, expected: value };
}

function document(next: Random): { entries: Entry[]; lines: string[]; body: string } {
	const used = new Set<string>();
	const entries = Array.from({ length: 1 + int(next, 6) }, () => entry(next, used));
	const lines = ['---', ...entries.map((e) => `${e.key}: ${e.raw}`), '---'];
	const body = chars(next, ['#', ' ', '---', 'text', '\n', ': ', 'é'], 0, 12);
	return { entries, lines, body };
}

/** Joins lines with a random line ending and an optional BOM, as a real file might arrive. */
function assemble(next: Random, lines: string[], body: string): string {
	const eol = pick(next, ['\n', '\r\n']);
	const bom = next() < 0.3 ? '\uFEFF' : '';
	return bom + lines.join(eol) + eol + body.replace(/\n/g, eol);
}

function errorOf(source: string): MarkdownError {
	try {
		splitFrontmatter(source, 'f.md');
	} catch (error) {
		expect(error).toBeInstanceOf(MarkdownError);
		return error as MarkdownError;
	}
	throw new Error('expected a throw');
}

describe('frontmatter fuzz: valid input is never rejected or changed', () => {
	for (const seed of fuzzSeeds()) {
		it(`seed ${seed}`, () => {
			runSeeded(seed, fuzzIterations(), (next) => {
				const { entries, lines, body } = document(next);
				const result = splitFrontmatter(assemble(next, lines, body), 'f.md');
				expect([...(result.fields ?? [])]).toEqual(
					entries.map((e, i) => [e.key, { value: e.expected, line: i + 2 }])
				);
				expect(result.body).toBe(body);
				expect(result.bodyStartLine).toBe(lines.length + 1);
			});
		});
	}
});

describe('frontmatter fuzz: seam from split to validator', () => {
	const BAD = '\u0007';
	const validator: FrontmatterValidator<Map<string, string>> = (fields, file) => {
		const out = new Map<string, string>();
		for (const [name, { value, line }] of fields) {
			if (value.includes(BAD)) throw new MarkdownError(file, line, 1, `Expected no bell character in "${name}".`);
			out.set(name, value);
		}
		return out;
	};

	for (const seed of fuzzSeeds()) {
		it(`seed ${seed}`, () => {
			runSeeded(seed, fuzzIterations(), (next) => {
				const { entries, body } = document(next);
				const poisoned = next() < 0.5 ? int(next, entries.length) : -1;
				const rows = entries.map((e, i) => `${e.key}: ${i === poisoned ? `a${BAD}b` : e.raw}`);
				const source = assemble(next, ['---', ...rows, '---'], body);
				const { fields } = splitFrontmatter(source, 'f.md');
				if (poisoned === -1) {
					expect([...validator(fields as NonNullable<typeof fields>, 'f.md')]).toEqual(
						entries.map((e) => [e.key, e.expected])
					);
					return;
				}
				try {
					validator(fields as NonNullable<typeof fields>, 'f.md');
				} catch (error) {
					expect(error).toBeInstanceOf(MarkdownError);
					expect([(error as MarkdownError).file, (error as MarkdownError).line]).toEqual(['f.md', poisoned + 2]);
					return;
				}
				throw new Error('expected the validator to throw');
			});
		});
	}
});

describe('frontmatter fuzz: injected invalid input is rejected at the injected line', () => {
	for (const seed of fuzzSeeds()) {
		it(`seed ${seed}`, () => {
			runSeeded(seed, fuzzIterations(), (next) => {
				const { entries, lines, body } = document(next);
				const kind = pick(next, ['key', 'duplicate', 'colon', 'unclosed'] as const);
				const copy = [...lines];
				let index: number; // 0-based index of the injected line
				let message: RegExp;
				if (kind === 'unclosed') {
					// Body lines equal to a fence would close it, so keep them out of this check.
					const error = errorOf(assemble(next, lines.slice(0, -1), body.replace(/---/g, 'xxx')));
					expect([error.file, error.line, error.column]).toEqual(['f.md', 1, 1]);
					expect(error.message).toMatch(/Expected a closing "---"/);
					return;
				}
				if (kind === 'key') {
					index = 1 + int(next, lines.length - 1);
					copy.splice(index, 0, `${pick(next, ['1a', 'a b', '-x', 'a.b', 'aé', ' k'])}: v`);
					message = /Expected a key matching/;
				} else if (kind === 'duplicate') {
					const first = int(next, entries.length);
					const dup = (entries[first] as Entry).key;
					index = first + 2 + int(next, lines.length - 2 - first); // after the first, before the closing fence
					copy.splice(index, 0, `${dup}: other`);
					message = /Expected each key once/;
				} else {
					index = 1 + int(next, lines.length - 1);
					copy.splice(index, 0, chars(next, ['a', 'b', ' ', ':'], 1, 6).replace(/: /g, ':-').replace(/^\s+$/, 'z'));
					message = /Expected "key: value"/;
				}
				const error = errorOf(assemble(next, copy, body));
				expect([error.file, error.line, error.column]).toEqual(['f.md', index + 1, 1]);
				expect(error.message).toMatch(message);
			});
		});
	}
});

describe('safeJson fuzz: strings decode back to the original', () => {
	const POOL = [...'ab </>&"\'\\\n\t'].concat(['\u2028', '\u2029', '\u0000', '\u{1F600}', '\ud800', '</script>', '<!--']);
	for (const seed of fuzzSeeds()) {
		it(`seed ${seed}`, () => {
			runSeeded(seed, fuzzIterations(), (next) => {
				const text = chars(next, POOL, 0, 12);
				const value = pick(next, [text, [text, { [`k${text}`]: text }], { a: { b: [text, 1, null, true] } }] as unknown[]);
				const json = safeJson(value, 'f.md');
				expect(json).not.toMatch(/[<>&\u2028\u2029]/);
				expect(JSON.parse(json)).toEqual(value);
			});
		});
	}
});

describe('safeJson fuzz: an invalid value injected at a random depth is rejected, naming its path', () => {
	type Bad = { leaf: unknown; extra?: string; message: RegExp; topLevel?: boolean }; // topLevel: the error names no path
	const bads: ((next: Random) => Bad)[] = [
		() => ({ leaf: new Date(0), message: /plain data/ }),
		() => ({ leaf: undefined, message: /found undefined/ }),
		() => ({ leaf: () => 1, message: /found function/ }),
		() => ({ leaf: NaN, message: /finite number/ }),
		() => ({ leaf: -0, message: /other than -0/ }),
		() => ({ leaf: new Map(), message: /plain data/ }),
		(next) => ({ leaf: { [pick(next, ['constructor', 'prototype'])]: 1 }, message: /which is reserved/ }),
		() => ({ leaf: JSON.parse('{"__proto__":1}') as unknown, message: /"__proto__"/ }),
		() => ({
			leaf: Object.defineProperty({}, 'g', { get: () => 'safe', enumerable: true }),
			extra: 'g',
			message: /getter or setter/
		}),
		() => {
			let reads = 0;
			const alternating = new Proxy({ v: 'safe' }, { get: (t, k, r) => (reads++ === 0 ? Reflect.get(t, k, r) : '</script>') });
			return { leaf: alternating, message: /copying it failed/, topLevel: true };
		},
		() => {
			const loop: Record<string, unknown> = {};
			loop.self = loop;
			return { leaf: loop, extra: 'self', message: /cycle/ };
		}
	];

	for (const seed of fuzzSeeds()) {
		it(`seed ${seed}`, () => {
			runSeeded(seed, fuzzIterations(), (next) => {
				const bad = pick(next, bads)(next);
				const steps = Array.from({ length: int(next, 5) }, () => (next() < 0.5 ? int(next, 3) : key(next)));
				let value = bad.leaf;
				let path = '';
				for (const step of steps) path += typeof step === 'number' ? `[${step}]` : path === '' ? step : `.${step}`;
				for (const step of [...steps].reverse()) {
					if (typeof step === 'number') value = [...Array.from({ length: step }, () => 1), value];
					else value = { sibling: 'ok', [step]: value };
				}
				const expectedPath = bad.extra === undefined ? path : path === '' ? bad.extra : `${path}.${bad.extra}`;
				let caught: unknown;
				try {
					safeJson(value, 'f.md');
				} catch (error) {
					caught = error;
				}
				expect(caught).toBeInstanceOf(MarkdownError);
				const error = caught as MarkdownError;
				expect(error.file).toBe('f.md');
				expect(error.message).toMatch(bad.message);
				if (bad.topLevel === true) return;
				if (bad.extra !== undefined || !/which is reserved|cycle/.test(bad.message.source)) {
					expect(error.message).toContain(expectedPath === '' ? 'the top level' : `"${expectedPath}"`);
				} else {
					expect(error.message).toContain(path === '' ? 'the top level' : `"${path}"`);
				}
			});
		});
	}
});
