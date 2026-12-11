/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { codeFrame } from '../src/domain/codeFrame.js';

describe('codeFrame', () => {
	it('shows up to two lines before the error line and a caret under the column', () => {
		const source = 'one\ntwo\nthree\nfour [a](javascript:x)\nfive';
		expect(codeFrame(source, 4, 6)).toBe('2 | two\n3 | three\n4 | four [a](javascript:x)\n  |      ^');
	});

	it('starts at line 1 near the top', () => {
		expect(codeFrame('a\nb', 1, 1)).toBe('1 | a\n  | ^');
		expect(codeFrame('a\nb', 2, 2)).toBe('1 | a\n2 | b\n  |  ^');
	});

	it('pads line numbers to the widest one shown', () => {
		const source = Array.from({ length: 10 }, (_, k) => `l${k + 1}`).join('\n');
		expect(codeFrame(source, 10, 1)).toBe(' 8 | l8\n 9 | l9\n10 | l10\n   | ^');
	});

	it('keeps tabs before the caret so it lines up, and reads CRLF and a BOM as the parser does', () => {
		expect(codeFrame('﻿a\r\n\tx = y', 2, 4)).toBe('1 | a\n2 | \tx = y\n  | \t  ^');
	});

	it('strips only a leading BOM', () => {
		expect(codeFrame('a\uFEFFb', 1, 1)).toBe('1 | a\uFEFFb\n  | ^');
	});

	it('is empty for a line outside the source', () => {
		expect(codeFrame('a', 0, 1)).toBe('');
		expect(codeFrame('a', 2, 1)).toBe('');
	});
});
