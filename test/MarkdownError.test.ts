/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { MarkdownError } from '../src/entities/MarkdownError.js';

describe('MarkdownError', () => {
	it('carries file, line, column and message', () => {
		const error = new MarkdownError('a.md', 3, 7, 'Expected x.');
		expect(error).toBeInstanceOf(Error);
		expect(error.name).toBe('MarkdownError');
		expect(error.message).toBe('Expected x.');
		expect([error.file, error.line, error.column]).toEqual(['a.md', 3, 7]);
	});
});
