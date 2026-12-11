/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { MarkdownError } from '../src/entities/MarkdownError.js';
import { splitFrontmatter } from '../src/domain/frontmatter.js';
import { safeJson } from '../src/domain/safeJson.js';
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

/** A valid value: either verbatim (never starts with a quote) or one properly quoted string. */
function entry(next: Random, used: Set<string>): Entry {
	let k = next() < 0.2 ? pick(next, SPECIAL_KEYS) : key(next);
	while (used.has(k)) k = key(next);
	used.add(k);
	if (next() < 0.5) {
		const quote = pick(next, ['"', "'"]);
		const inner = chars(next, VALUE_CHARS, 0, 8).split(quote).join('').replace(/\\/g, '\\\\');
		return { key: k, raw: `${quote}${inner}${quote}`, expected: inner };
	}
	const text = (chars(next, VALUE_CHARS, 1, 10) + 'x').trim().replace(/^["']/, 'q');
	const value = text.trim();
	return { key: k, raw: value, expected: value };
}

function document(next: Random): { entries: Entry[]; lines: string[]; body: string } {
	const used = new Set<string>();
	const entries = Array.from({ length: 1 + int(next, 6) }, () => entry(next, used));
	const lines = ['---', ...entries.map((e) => `${e.key}: ${e.raw}`), '---'];
	const body = chars(next, ['#', ' ', '---', 'text', '\n', ': ', 'é'], 0, 12);
	return { entries, lines, body };
}

function errorOf(source: string): MarkdownError {
	try {
		splitFrontmatter(source, 'f.md');
	} catch (error) {
		return error as MarkdownError;
	}
	throw new Error('expected a throw');
}

describe('frontmatter fuzz: valid input is never rejected or changed', () => {
	for (const seed of fuzzSeeds()) {
		it(`seed ${seed}`, () => {
			runSeeded(seed, fuzzIterations(), (next) => {
				const { entries, lines, body } = document(next);
				const eol = pick(next, ['\n', '\r\n']);
				const bom = next() < 0.3 ? '\uFEFF' : '';
				const source = bom + lines.join(eol) + eol + body.replace(/\n/g, eol);
				const result = splitFrontmatter(source, 'f.md');
				expect([...(result.fields ?? [])]).toEqual(
					entries.map((e, i) => [e.key, { value: e.expected, line: i + 2 }])
				);
				expect(result.body).toBe(body);
				expect(result.bodyStartLine).toBe(lines.length + 1);
			});
		});
	}
});

describe('frontmatter fuzz: injected invalid input is rejected at the injected line', () => {
	for (const seed of fuzzSeeds()) {
		it(`seed ${seed}`, () => {
			runSeeded(seed, fuzzIterations(), (next) => {
				const { entries, lines, body } = document(next);
				const at = 1 + int(next, lines.length - 1); // index among the lines, before the closing fence
				const kind = pick(next, ['key', 'duplicate', 'colon', 'unclosed'] as const);
				const copy = [...lines];
				if (kind === 'key') {
					copy.splice(at, 0, `${pick(next, ['1a', 'a b', '-x', 'a.b', 'aé', ' k'])}: v`);
				} else if (kind === 'duplicate') {
					const dup = (entries[int(next, entries.length)] as Entry).key;
					const insertAt = 1 + entries.findIndex((e) => e.key === dup) + 1 + int(next, lines.length - 2 - entries.findIndex((e) => e.key === dup));
					copy.splice(insertAt, 0, `${dup}: other`);
					return expectAt(copy, body, insertAt + 1);
				} else if (kind === 'colon') {
					copy.splice(at, 0, chars(next, ['a', 'b', ' ', ':'], 1, 6).replace(/: /g, ':-').replace(/^\s+$/, 'z'));
				} else {
					return expectUnclosed(lines.slice(0, -1), body);
				}
				expectAt(copy, body, at + 1);
			});
		});
	}
});

function expectAt(lines: string[], body: string, line: number): void {
	const error = errorOf(lines.join("\n") + "\n" + body);
	expect(error).toBeInstanceOf(MarkdownError);
	expect([error.line, error.column]).toEqual([line, 1]);
}

function expectUnclosed(lines: string[], body: string): void {
	// Body lines that equal a fence would close it, so keep them out of this check.
	const safeBody = body.replace(/---/g, 'xxx');
	const error = errorOf(lines.join('\n') + '\n' + safeBody);
	expect([error.line, error.column]).toEqual([1, 1]);
}

describe('safeJson fuzz: strings decode back to the original', () => {
	const POOL = [...'ab </>&"\'\\\n\t'].concat(['\u2028', '\u2029', '\u0000', '\u{1F600}', '\ud800', '</script>', '<!--']);
	for (const seed of fuzzSeeds()) {
		it(`seed ${seed}`, () => {
			runSeeded(seed, fuzzIterations(), (next) => {
				const text = chars(next, POOL, 0, 12);
				const value = pick(next, [text, [text, { [`k${text}`]: text }], { a: { b: [text, 1, null, true] } }] as unknown[]);
				const json = safeJson(value, 'f.md');
				expect(json).not.toMatch(/[<>&\u2028\u2029]/);
				expect(JSON.parse(json)).toEqual(JSON.parse(JSON.stringify(value)));
			});
		});
	}
});
