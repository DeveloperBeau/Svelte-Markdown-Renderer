/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import * as index from '../src/index.js';
import * as frontmatter from '../src/frontmatter.js';
import { MarkdownError } from '../src/entities/MarkdownError.js';
import { splitFrontmatter } from '../src/domain/frontmatter.js';

describe('entry exports', () => {
	it('index exports nothing yet', () => {
		expect(Object.keys(index).sort()).toEqual([]);
	});

	it('frontmatter exports splitFrontmatter and MarkdownError', () => {
		expect(Object.keys(frontmatter).sort()).toEqual(['MarkdownError', 'splitFrontmatter']);
		expect(frontmatter.MarkdownError).toBe(MarkdownError);
		expect(frontmatter.splitFrontmatter).toBe(splitFrontmatter);
	});
});
