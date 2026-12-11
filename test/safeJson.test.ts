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
	it('a sparse array', () => throws([1, , 2], /dense array/)); // eslint-disable-line no-sparse-arrays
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
	it('an own toJSON function', () => throws({ toJSON: () => 5 }, /found function/));
	it('-0', () => {
		throws(-0, /other than -0 at the top level/);
		throws({ z: [-0] }, /"z\[0\]"/);
		expect(safeJson(0, 'p.md')).toBe('0');
	});
	it('a non-enumerable property', () => {
		throws(Object.defineProperty({}, 'h', { value: 1, enumerable: false }), /hidden/);
		throws(Object.defineProperty({}, 'toJSON', { value: () => [], enumerable: false }), /hidden/);
	});
	it('a non-enumerable property on an array', () => {
		throws(Object.defineProperty([1], 'h', { value: 1, enumerable: false }), /hidden/);
	});
	it('an extra property on an array', () => {
		const arr = [1] as unknown[] & { extra?: number };
		arr.extra = 1;
		throws(arr, /dense array/);
	});
	it('a symbol key', () => {
		throws({ [Symbol('s')]: 1 }, /symbol keys at the top level/);
		throws([Object.assign([1], { [Symbol('s')]: 1 })], /symbol keys at "\[0\]"/);
	});
	it('a getter, which could return different values on each read', () => {
		let reads = 0;
		const sneaky = {
			get a() {
				return reads++ === 0 ? 'safe' : '</script>';
			}
		};
		throws(sneaky, /at "a".*getter or setter/);
		expect(reads).toBe(0);
		throws({ n: { get b() { return 1; } } }, /at "n\.b".*getter or setter/);
	});
	it('a setter-only property', () => {
		throws({ set s(_v: number) {} }, /at "s".*getter or setter/);
	});
	it('an accessor on an array element', () => {
		throws(Object.defineProperty([0, 1], '1', { get: () => 1, enumerable: true }), /at "\[1\]".*getter or setter/);
	});
	it('a Proxy whose reads alternate, reading each property at most once', () => {
		const reads: Record<string, number> = {};
		const target = { a: 'safe', b: 'safe' };
		const proxy = new Proxy(target, {
			get(t, prop, receiver) {
				const name = String(prop);
				reads[name] = (reads[name] ?? 0) + 1;
				return reads[name] === 1 ? Reflect.get(t, prop, receiver) : '</script>';
			}
		});
		throws(proxy, /could not be cloned/);
		expect(Object.values(reads).every((n) => n <= 1)).toBe(true);
	});
	it('reports a nested problem once, with its own message', () => {
		throws({ a: { b: undefined } }, /^Expected JSON data at "a\.b", but found undefined, which does not survive a JSON round trip\.$/);
	});
	it('a Proxy whose get trap throws, naming the path', () => {
		const boom = new Proxy({ x: 1 }, { get: () => { throw new Error('boom'); } });
		throws({ a: [boom] }, /"a\[0\]\.x"/);
		throws({ a: [new Proxy({ x: 1 }, { get: (t, k) => { if (k === 'x') throw new Error('boom x'); return undefined; } })] }, /"a\[0\]\.x" to be readable, but reading it threw: boom x/);
		throws({ a: new Proxy([1], { get: (t, k) => { if (k === '0') throw 'plain string'; return Reflect.get(t, k); } }) }, /"a\[0\]" to be readable.*plain string/);
	});
	it('a Proxy whose other traps throw, naming the path', () => {
		const keys = new Proxy({}, { ownKeys: () => { throw new Error('no keys'); } });
		throws({ k: keys }, /"k" to be inspectable, but inspecting it threw: no keys/);
		throws(new Proxy({}, { getPrototypeOf: () => { throw new Error('no proto'); } }), /the top level to be inspectable.*no proto/);
	});
	it('a nested Proxy, in an object or an array', () => {
		throws({ a: { b: new Proxy({ c: 1 }, {}) } }, /copying it failed/);
		throws([1, new Proxy([2], {})], /copying it failed/);
		throws(new Proxy({}, {}), /copied once/);
	});
	it('serialises the snapshot, not a second read of the original', () => {
		expect(safeJson({ a: [1, { b: 'x' }] }, 'p.md')).toBe('{"a":[1,{"b":"x"}]}');
	});
	it('names the path of the offender', () => {
		throws({ a: { b: [1, 2, { c: undefined }] } }, /found undefined/);
		throws({ a: { b: [1, 2, { c: undefined }] } }, /at "a\.b\[2\]\.c"/);
		throws({ a: [new Date(0)] }, /at "a\[0\]"/);
		throws({ a: { __proto__: null, constructor: 1 } }, /"constructor" at "a"/);
		throws({ a: NaN }, /at "a"/);
		const cyc: Record<string, unknown> = { x: {} };
		(cyc.x as Record<string, unknown>).back = cyc;
		throws(cyc, /but "x\.back" points back to one of its parents/);
	});
	it('accepts keys that only resemble the reserved ones', () => {
		expect(safeJson({ Constructor: 1, proto: 2 }, 'p.md')).toBe('{"Constructor":1,"proto":2}');
	});
	it('accepts shared, non-cyclic references', () => {
		const shared = { n: 1 };
		expect(safeJson([shared, shared], 'p.md')).toBe('[{"n":1},{"n":1}]');
	});
});
