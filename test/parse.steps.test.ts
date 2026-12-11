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

// One step per line the block scanner consumes, plus one per inline character.
describe('scanMarkdown step counts', () => {
	it('counts a one-line paragraph', () => {
		expect(steps('ab')).toBe(1 + 2);
	});

	it('counts inline constructs and blank lines', () => {
		expect(steps('*a* `b`\n\n[c](d)')).toBe(3 + 7 + 6);
	});

	it('counts headings, lists and fenced code', () => {
		expect(steps('## h\n- x\n\n```\nq\n```')).toBe(6 + 1 + 1);
	});

	it('counts the lines of a style element and a rule', () => {
		expect(steps('<style>\na\n</style>\n---')).toBe(3 + 1);
	});

	it('counts every component tag character after "<"', () => {
		expect(steps('<A b="1" />')).toBe(10);
	});

	it('counts paragraph line joins as characters', () => {
		expect(steps('a\nb')).toBe(2 + 3);
	});
});
