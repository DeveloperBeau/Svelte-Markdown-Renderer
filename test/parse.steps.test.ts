/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { scanMarkdown } from '../src/domain/parse.js';

const options = { headingLevels: { min: 2, max: 3 } };

function steps(body: string): number {
	let count = 0;
	scanMarkdown(body, 'post.md', 1, options, () => {
		count++;
	});
	return count;
}

// One step per line the block scanner consumes, plus one per character an inline, tag or search loop passes.
describe('scanMarkdown step counts', () => {
	it('counts a one-line paragraph', () => {
		expect(steps('ab')).toBe(1 + 2);
	});

	it('counts inline constructs and blank lines', () => {
		// Lines, inline characters, then the code span search (2) and the URL scan (2).
		expect(steps('*a* `b`\n\n[c](d)')).toBe(3 + 7 + 6 + 2 + 2);
	});

	it('counts headings, lists and fenced code', () => {
		expect(steps('## h\n- x\n\n```\nq\n```')).toBe(6 + 1 + 1);
	});

	it('counts the closing tag search of a style element and a rule', () => {
		// The search for </style> passes 10 characters; the rule is one line.
		expect(steps('<style>\na\n</style>\n---')).toBe(10 + 1);
	});

	it('counts component tag characters and value searches', () => {
		// A, space, b, =, the value search past 1, space, / and >.
		expect(steps('<A b="1" />')).toBe(8);
	});

	it('counts the image alt scan', () => {
		// One line, seven characters, the alt scan (1) and the URL scan (2).
		expect(steps('![a](b)')).toBe(1 + 7 + 1 + 2);
	});

	it('counts a failed closing tag search up to the end of the body', () => {
		let count = 0;
		expect(() =>
			scanMarkdown('<Note>ab', 'post.md', 1, options, () => {
				count++;
			})
		).toThrow('Expected a closing </Note>.');
		// N, o, t, e and > in the tag, then the search past a and b.
		expect(count).toBe(5 + 2);
	});

	it('counts paragraph line joins as characters', () => {
		expect(steps('a\nb')).toBe(2 + 3);
	});
});
