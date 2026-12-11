/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import type { FrontmatterFields } from '../src/entities/options.js';
import { metadataModule } from '../src/domain/metadataModule.js';
import { fuzzIterations, fuzzSeeds, pick, runSeeded, type Random } from './fuzz/prng.js';
import { between, oneIn, some } from './fuzz/rng.js';

const FIRST = [...'abcXYZ_'];
const REST = [...'abcXYZ019_-'];
/** Value text that is hard to embed in a module: script ends, comments, quotes, backslashes and line separators. */
const PIECES = ['a', 'Z9', ' ', '</script>', '<!--', '-->', '&amp;', '"', "'", '\\', '\\"', '`${x}`', '\u2028', '\u2029', 'café', '☃', '{', '}', ': '];
/** Keys that name Object.prototype members; only the reserved ones (__proto__, constructor, prototype) are left out. */
const SPECIAL_KEYS = ['toString', 'hasOwnProperty', 'valueOf', '__defineGetter__'];

function key(next: Random): string {
	if (oneIn(next, 5)) return pick(next, SPECIAL_KEYS);
	return pick(next, FIRST) + some(next, 0, 6, () => pick(next, REST)).join('');
}

/** A value as written in the file (always quoted, so leading and trailing text survives) and as parsed. */
function value(next: Random): { raw: string; parsed: string } {
	const inner = some(next, 0, 6, () => pick(next, PIECES)).join('');
	const quote = pick(next, ['"', "'"]);
	// A backslash right before the closing quote would escape it, so the value would not be one quoted string.
	const kept = inner.split(quote).join('').replace(/\\$/, '\\x');
	return { raw: `${quote}${kept}${quote}`, parsed: kept };
}

function frontmatter(next: Random): { source: string; expected: Record<string, string> } {
	const expected: Record<string, string> = {};
	const lines: string[] = [];
	for (let k = between(next, 0, 6); k > 0; k--) {
		const name = key(next);
		if (Object.hasOwn(expected, name)) continue;
		const { raw, parsed } = value(next);
		Object.defineProperty(expected, name, { value: parsed, enumerable: true, writable: true, configurable: true });
		lines.push(`${name}: ${raw}`);
	}
	return { source: `---\n${lines.join('\n')}\n---\n# not parsed <div>`, expected };
}

/** Evaluates a metadata module's text and returns its `metadata`. */
function evaluate(code: string): unknown {
	return new Function(code.replace(/^export const metadata = /, 'return '))();
}

describe('metadataModule fuzz: valid frontmatter round-trips through the module text', () => {
	for (const seed of fuzzSeeds()) {
		it(`seed ${seed}`, () => {
			runSeeded(seed, fuzzIterations(), (next) => {
				const { source, expected } = frontmatter(next);
				const plain = metadataModule(source, 'post.md', { include: '**/*.md' });
				expect(plain).toMatch(/^export const metadata = \{.*\};$/s);
				expect(plain).not.toMatch(/[<>&\u2028\u2029]/);
				expect(evaluate(plain)).toEqual(expected);
				const validator = (fields: FrontmatterFields) => ({ entries: [...fields].map(([name, field]) => [name, field.value, field.line]) });
				const typed = metadataModule(source, 'post.md', { include: '**/*.md', frontmatter: validator });
				expect(evaluate(typed)).toEqual({ entries: Object.entries(expected).map(([name, text], k) => [name, text, k + 2]) });
			});
		});
	}
});
