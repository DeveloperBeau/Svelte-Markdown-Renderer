/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import * as compiler from '../src/compiler.js';
import * as frontmatter from '../src/frontmatter.js';
import * as index from '../src/index.js';
import { compileMarkdown } from '../src/domain/compile.js';
import { DEFAULT_ELEMENTS } from '../src/domain/elements.js';
import { splitFrontmatter } from '../src/domain/frontmatter.js';
import { applyLayout, leadParagraph, wrapSections } from '../src/domain/layout.js';
import { metadataModule } from '../src/domain/metadataModule.js';
import { validateOptions } from '../src/domain/options.js';
import { parseMarkdown } from '../src/domain/parse.js';
import { isSafeUrl } from '../src/domain/url.js';
import { MarkdownError } from '../src/entities/MarkdownError.js';
import { svelteMarkdown } from '../src/infrastructure/vitePlugin.js';

const COMPILER = {
	compileMarkdown,
	metadataModule,
	validateOptions,
	splitFrontmatter,
	parseMarkdown,
	applyLayout,
	leadParagraph,
	wrapSections,
	DEFAULT_ELEMENTS,
	MarkdownError,
	isSafeUrl
};

describe('entry exports', () => {
	it('index exports the plugin and the compile pipeline', () => {
		expect(Object.keys(index).sort()).toEqual(['svelteMarkdown', ...Object.keys(COMPILER)].sort());
		expect({ ...index }).toEqual({ svelteMarkdown, ...COMPILER });
	});

	it('compiler exports the compile pipeline without the plugin', () => {
		expect(Object.keys(compiler).sort()).toEqual(Object.keys(COMPILER).sort());
		expect({ ...compiler }).toEqual(COMPILER);
	});

	it('frontmatter exports splitFrontmatter and MarkdownError', () => {
		expect(Object.keys(frontmatter).sort()).toEqual(['MarkdownError', 'splitFrontmatter']);
		expect(frontmatter.MarkdownError).toBe(MarkdownError);
		expect(frontmatter.splitFrontmatter).toBe(splitFrontmatter);
	});
});
