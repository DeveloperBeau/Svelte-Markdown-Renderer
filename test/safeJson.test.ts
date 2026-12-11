/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { MarkdownError } from '../src/entities/MarkdownError.js';
import { safeJson } from '../src/domain/safeJson.js';

const throws = (value: unknown, expected: RegExp) => {
	let caught: unknown;
	try {
		safeJson(value, 'p.md');
	} catch (error) {
		caught = error;
	}
	expect(caught).toBeInstanceOf(MarkdownError);
	const error = caught as MarkdownError;
	expect([error.file, error.line, error.column]).toEqual(['p.md', 1, 1]);
	expect(error.message).toMatch(expected);
};

describe('safeJson escaping', () => {
	it('escapes script-breaking characters', () => {
		const json = safeJson('a </script> b', 'p.md');
		expect(json).not.toContain('<');
		expect(json).toBe('"a \\u003c/script\\u003e b"');
		expect(JSON.parse(json)).toBe('a </script> b');
	});

	it.each([
		['<', '\\u003c'],
		['>', '\\u003e'],
		['&', '\\u0026'],
		['\u2028', '\\u2028'],
		['\u2029', '\\u2029']
	])('escapes %j', (char, escaped) => {
		expect(safeJson(char, 'p.md')).toBe(`"${escaped}"`);
	});

	it('escapes in keys and nested values', () => {
		const value = { '<k>': ['&', { n: 1, ok: true, z: null }] };
		const json = safeJson(value, 'p.md');
		expect(json).toBe('{"\\u003ck\\u003e":["\\u0026",{"n":1,"ok":true,"z":null}]}');
		expect(JSON.parse(json)).toEqual(value);
	});

	it('accepts null-prototype objects and plain arrays', () => {
		const bare = Object.assign(Object.create(null), { a: 1 });
		expect(safeJson(bare, 'p.md')).toBe('{"a":1}');
		expect(safeJson([1, 'x'], 'p.md')).toBe('[1,"x"]');
	});
});

describe('safeJson rejects', () => {
	const unsupported = /does not survive a JSON round trip/;
	it('undefined', () => throws(undefined, unsupported));
	it('an undefined-valued key', () => throws({ a: undefined }, /found undefined/));
	it('a function', () => throws(() => 1, /found function/));
	it('a function value', () => throws({ f: () => 1 }, /found function/));
	it('a symbol', () => throws(Symbol('s'), /found symbol/));
	it('a BigInt', () => throws(1n, /found bigint/));
	it('NaN', () => throws({ n: NaN }, /finite number/));
	it('Infinity', () => throws([Infinity], /finite number/));
	it('a sparse array', () => throws([1, , 2], /found undefined/)); // eslint-disable-line no-sparse-arrays
	it('a Date', () => throws(new Date(0), /plain data/));
	it('a nested Date', () => throws({ d: new Date(0) }, /plain data/));
	it('a cycle', () => {
		const a: Record<string, unknown> = {};
		a.self = a;
		throws(a, /cycle/);
	});
	it('an array cycle', () => {
		const a: unknown[] = [];
		a.push([a]);
		throws(a, /cycle/);
	});
	it('a Map', () => throws(new Map(), /plain data/));
	it('a Set', () => throws(new Set(), /plain data/));
	it('a class instance', () => {
		class Point {
			x = 1;
		}
		throws(new Point(), /plain data/);
	});
	it('an own __proto__ key', () => throws({ ['__proto__']: 1 }, /"__proto__"/));
	it('an own constructor key', () => throws({ constructor: 1 }, /"constructor"/));
	it('an own prototype key', () => throws({ nested: [{ prototype: 1 }] }, /"prototype"/));
	it('an own toJSON function, even a hidden one', () => {
		throws({ toJSON: () => 5 }, /found function/);
		throws(Object.defineProperty({}, 'toJSON', { value: () => [], enumerable: false }), /found function/);
	});
	it('accepts keys that only resemble the reserved ones', () => {
		expect(safeJson({ Constructor: 1, proto: 2 }, 'p.md')).toBe('{"Constructor":1,"proto":2}');
	});
	it('accepts shared, non-cyclic references', () => {
		const shared = { n: 1 };
		expect(safeJson([shared, shared], 'p.md')).toBe('[{"n":1},{"n":1}]');
	});
});
