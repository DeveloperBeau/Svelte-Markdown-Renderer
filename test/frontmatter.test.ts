/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { MarkdownError } from '../src/entities/MarkdownError.js';
import { splitFrontmatter } from '../src/domain/frontmatter.js';

const fm = (...lines: string[]) => ['---', ...lines, '---', ''].join('\n');
const values = (source: string) =>
	Object.fromEntries([...(splitFrontmatter(source, 'p.md').fields ?? [])].map(([k, v]) => [k, v.value]));

const errorOf = (source: string): MarkdownError => {
	try {
		splitFrontmatter(source, 'p.md');
	} catch (error) {
		expect(error).toBeInstanceOf(MarkdownError);
		return error as MarkdownError;
	}
	throw new Error('expected a throw');
};

describe('splitFrontmatter fields', () => {
	it('splits only on the first ": "', () => {
		expect(values(fm('title: A 1.16: b'))).toEqual({ title: 'A 1.16: b' });
	});

	it('records value and 1-based line, in order', () => {
		const { fields } = splitFrontmatter(fm('a: 1', '', 'b: 2'), 'p.md');
		expect([...(fields as Map<string, unknown>)]).toEqual([
			['a', { value: '1', line: 2 }],
			['b', { value: '2', line: 4 }]
		]);
	});

	it('trims the value and allows an empty one', () => {
		expect(values(fm('a:   x y  ', 'b: '))).toEqual({ a: 'x y', b: '' });
	});

	it('skips blank and whitespace-only lines', () => {
		expect(values(fm('a: 1', '   ', 'b: 2'))).toEqual({ a: '1', b: '2' });
	});

	it('skips blank and whitespace-only lines by design, keeping later line numbers', () => {
		const { fields } = splitFrontmatter('---\n\n  \na: 1\n\t\nb: 2\n---\n', 'p.md');
		expect([...(fields ?? [])]).toEqual([
			['a', { value: '1', line: 4 }],
			['b', { value: '2', line: 6 }]
		]);
	});

	it('keeps Unicode', () => {
		expect(values(fm('t: caf\u00e9 \u2603: \u{1F600}'))).toEqual({ t: 'caf\u00e9 \u2603: \u{1F600}' });
	});
});

describe('splitFrontmatter quotes', () => {
	it.each([
		['"A: b"', 'A: b'],
		["'A: b'", 'A: b'],
		['""', ''],
		["''", ''],
		['"it\'s"', "it's"],
		["'say \"hi\"'", 'say "hi"'],
		['"a \\" b"', 'a \\" b'],
		['"a \\\\"', 'a \\\\'],
		['"a\\ b"', 'a\\ b'],
		['"Foo" and "bar"', '"Foo" and "bar"'],
		["'Foo' and 'bar'", "'Foo' and 'bar'"],
		['"unterminated', '"unterminated'],
		['"trailing\\"', '"trailing\\"'],
		['"mixed\'', '"mixed\''],
		['"', '"'],
		['plain "x"', 'plain "x"'],
		['"x" tail', '"x" tail'],
		['"a"b"', '"a"b"'],
	])('%s becomes %s', (raw, expected) => {
		expect(splitFrontmatter(`---\nk: ${raw}\n---\n`, 'p.md').fields?.get('k')?.value).toBe(expected);
	});
});

describe('splitFrontmatter keys', () => {
	it.each(['__proto__', 'constructor', 'toString', 'a-b', '_x', 'A1'])('stores %s as an ordinary key', (key) => {
		const { fields } = splitFrontmatter(fm(`${key}: 1`, 'other: 2'), 'p.md');
		expect(fields?.get(key)).toEqual({ value: '1', line: 2 });
		expect(fields?.size).toBe(2);
		expect(Object.getPrototypeOf(fields)).toBe(Map.prototype);
	});

	it('does not see an inherited name as a duplicate', () => {
		expect(values(fm('toString: 1', 'constructor: 2', '__proto__: 3'))).toEqual({
			toString: '1',
			constructor: '2',
			['__proto__']: '3'
		});
	});

	it.each(['1a', 'a b', '-a', 'a.b', '', ' a'])('rejects key %j at its line, column 1', (key) => {
		const error = errorOf(fm('ok: 1', `${key}: v`));
		expect([error.file, error.line, error.column]).toEqual(['p.md', 3, 1]);
		expect(error.message).toContain('Expected a key matching');
		expect(error.message).toContain(`"${key}"`);
	});
});

describe('splitFrontmatter errors', () => {
	it('throws on a duplicate key at its line', () => {
		const error = errorOf(fm('a: 1', 'b: 2', 'a: 3'));
		expect([error.line, error.column]).toEqual([4, 1]);
		expect(error.message).toBe('Expected each key once, but "a" is repeated.');
	});

	it('throws on a line with no ": "', () => {
		const error = errorOf(fm('a: 1', 'oops', 'b: 2'));
		expect([error.file, error.line, error.column]).toEqual(['p.md', 3, 1]);
		expect(error.message).toBe('Expected "key: value" in the frontmatter.');
	});

	it('throws on "key:" with no space', () => {
		expect(errorOf(fm('key:')).line).toBe(2);
	});

	it('throws on an unclosed fence at line 1, column 1', () => {
		const error = errorOf('---\na: 1\nbody');
		expect([error.file, error.line, error.column]).toEqual(['p.md', 1, 1]);
		expect(error.message).toBe('Expected a closing "---" line for the frontmatter.');
	});

	it('throws on a bare opening fence', () => {
		expect(errorOf('---').line).toBe(1);
	});
});

describe('splitFrontmatter body', () => {
	it('returns null fields and the whole file when there is no frontmatter', () => {
		const source = '# Title\n\n---\nnot: frontmatter\n---\n';
		expect(splitFrontmatter(source, 'p.md')).toEqual({ fields: null, body: source, bodyStartLine: 1 });
	});

	it('does not treat a fence with trailing text or leading space as frontmatter', () => {
		expect(splitFrontmatter('--- x\na: 1\n---\n', 'p.md').fields).toBeNull();
		expect(splitFrontmatter(' ---\na: 1\n---\n', 'p.md').fields).toBeNull();
		expect(splitFrontmatter('', 'p.md')).toEqual({ fields: null, body: '', bodyStartLine: 1 });
	});

	it('returns the body after the closing fence and its start line', () => {
		const result = splitFrontmatter('---\na: 1\nb: 2\n---\nHello\n\n---\nworld\n', 'p.md');
		expect(result.body).toBe('Hello\n\n---\nworld\n');
		expect(result.bodyStartLine).toBe(5);
	});

	it('accepts trailing whitespace on both fences', () => {
		const result = splitFrontmatter('---  \na: 1\n--- \t\nBody', 'p.md');
		expect(result).toEqual({ fields: new Map([['a', { value: '1', line: 2 }]]), body: 'Body', bodyStartLine: 4 });
	});

	it('handles an empty frontmatter block and an empty body', () => {
		expect(splitFrontmatter('---\n---', 'p.md')).toEqual({ fields: new Map(), body: '', bodyStartLine: 3 });
		expect(splitFrontmatter('---\na: 1\n---\n', 'p.md').body).toBe('');
	});

	it('gives the same result for CRLF and BOM as for LF', () => {
		const lf = '---\ntitle: A\ntags: x\n---\nBody\nmore\n';
		const expected = splitFrontmatter(lf, 'p.md');
		expect(splitFrontmatter(lf.replace(/\n/g, '\r\n'), 'p.md')).toEqual(expected);
		expect(splitFrontmatter(`\uFEFF${lf}`, 'p.md')).toEqual(expected);
		expect(splitFrontmatter(`\uFEFF${lf.replace(/\n/g, '\r\n')}`, 'p.md')).toEqual(expected);
		const plain = 'Just\ntext\n';
		expect(splitFrontmatter(`\uFEFF${plain.replace(/\n/g, '\r\n')}`, 'p.md')).toEqual(splitFrontmatter(plain, 'p.md'));
	});

	it('strips a BOM only at the start', () => {
		expect(splitFrontmatter('a\uFEFF', 'p.md').body).toBe('a\uFEFF');
	});
});
