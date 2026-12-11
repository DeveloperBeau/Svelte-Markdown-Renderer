/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import type { ElementKind, ElementTarget } from '../src/entities/elements.js';
import { MarkdownError } from '../src/entities/MarkdownError.js';
import type { FrontmatterFields, MarkdownOptions } from '../src/entities/options.js';
import { compileMarkdown } from '../src/domain/compile.js';
import { allowedTags, DEFAULT_ELEMENTS } from '../src/domain/elements.js';
import { leadParagraph, wrapSections } from '../src/domain/layout.js';
import { validDocument } from './fuzz/generate.js';
import { fuzzIterations, fuzzSeeds, pick, runSeeded, type Random } from './fuzz/prng.js';
import { between, oneIn, some } from './fuzz/rng.js';

const FILE = '/site/src/post.md';
/** The component names the generator uses; every valid options object maps them. */
const NAMES = ['Note', 'Callout2', 'A_b'];
const FROMS = ['./Note.svelte', '../lib/X.svelte', '$lib/Y.svelte', '#ui/z', '@scope/ui', 'ui-kit/sub/path.js'];
const EXPORTS = [undefined, 'Named', '_x', '$y', 'Default2'];
const KINDS = Object.keys(DEFAULT_ELEMENTS) as ElementKind[];

function target(next: Random, kind: ElementKind): ElementTarget {
	if (oneIn(next, 2)) {
		const tags = allowedTags(kind);
		return { tag: tags === null ? pick(next, ['x', 'h9', '']) : pick(next, [...tags]) };
	}
	const name = pick(next, EXPORTS);
	return { component: 'C', from: pick(next, FROMS), ...(name === undefined ? {} : { export: name }) };
}

/** Random valid options that every generated document compiles with. */
function validOptions(next: Random): MarkdownOptions<unknown> {
	const kinds = some(next, 0, 5, () => pick(next, KINDS));
	const rules = [leadParagraph(), wrapSections({ level: 2, breakOn: ['Note'] }), wrapSections({ level: 3, element: 'article' })];
	const options: MarkdownOptions<unknown> = {
		include: pick(next, ['**/*.md', /\.md$/, ['src/**/*.md'], () => true]),
		elements: Object.fromEntries(kinds.map((kind) => [kind, target(next, kind)])),
		components: Object.fromEntries(NAMES.map((name) => [name, { from: pick(next, FROMS) }])),
		layout: some(next, 0, 2, () => pick(next, rules)),
		headingLevels: { min: between(next, 1, 2), max: between(next, 3, 6) },
		allowedSchemes: { link: ['http', 'https', 'mailto', ...some(next, 0, 2, () => pick(next, ['ftp', 'web+app', 'tel']))] },
		urlProps: some(next, 0, 3, () => pick(next, ['href', 'src', 'poster']))
	};
	if (oneIn(next, 2)) options.exclude = pick(next, ['**/drafts/**', /draft/, []]);
	if (oneIn(next, 2)) options.frontmatter = (fields: FrontmatterFields) => ({ count: fields.size });
	return options;
}

/**
 * A generated document with frontmatter in front (after any BOM). A document may start with a `---` rule, which
 * without frontmatter before it would open a frontmatter block instead.
 */
function document(next: Random): string {
	const { source } = validDocument(next);
	const bom = source.startsWith('\uFEFF') ? '\uFEFF' : '';
	return `${bom}---\ntitle: "T"\n${oneIn(next, 2) ? 'date: 2026-12-12\n' : ''}---\n${source.slice(bom.length)}`;
}

/** One invalid option each, as [key, value]. */
const INVALID: readonly [string, unknown][] = [
	['include', undefined],
	['include', 3],
	['include', [/a/, null]],
	['exclude', () => true],
	['elements', { table: { tag: 'table' } }],
	['elements', { paragraph: { tag: 'script' } }],
	['elements', { image: { tag: 'img src=x onerror=alert(1)' } }],
	['elements', { lead: { component: 'L', from: 'https://evil.dev/x.js' } }],
	['elements', { lead: { component: 'L', from: 'fs' } }],
	['elements', { lead: { component: 'L', from: './L.svelte', export: 'x as y' } }],
	['elements', { lead: { tag: 'p', component: 'L', from: './L.svelte' } }],
	['components', { note: { from: './n.js' } }],
	['components', { Note: { from: '//cdn/x.js' } }],
	['components', { Note: { from: './n.js', export: 'default' } }],
	['components', { Note: { from: './n.js', export: 'a}from"x";import{b' } }],
	['layout', [null]],
	['frontmatter', 'title'],
	['headingLevels', { min: 0, max: 3 }],
	['headingLevels', { min: 4, max: 3 }],
	['headingLevels', { min: 2, max: 7 }],
	['allowedSchemes', { link: ['javascript:'] }],
	['allowedSchemes', { image: ['Data'] }],
	['allowedSchemes', { link: ['https', 'javascript'] }],
	['allowedSchemes', { image: ['data'] }],
	['elements', { lead: { component: 'lead', from: './L.svelte' } }],
	['urlProps', ['on:click']],
	['unknown', true]
];

describe('compile fuzz: valid documents with valid options never throw', () => {
	for (const seed of fuzzSeeds()) {
		it(`seed ${seed}`, () => {
			runSeeded(seed, Math.ceil(fuzzIterations() / 2), (next) => {
				const svelte = compileMarkdown(document(next), FILE, validOptions(next));
				expect(svelte.startsWith('<svelte:options runes={true} />\n')).toBe(true);
			});
		});
	}
});

describe('compile fuzz: any invalid option throws a MarkdownError for "<options>"', () => {
	const seen = new Set<number>();
	for (const seed of fuzzSeeds()) {
		it(`seed ${seed}`, () => {
			runSeeded(seed, fuzzIterations(), (next) => {
				const index = Math.floor(next() * INVALID.length);
				const [key, value] = INVALID[index] as [string, unknown];
				seen.add(index);
				const options = { ...validOptions(next), [key]: value } as MarkdownOptions<unknown>;
				let error: unknown = null;
				try {
					compileMarkdown(document(next), FILE, options);
				} catch (caught) {
					error = caught;
				}
				expect(error, `${key}: ${String(value)}`).toBeInstanceOf(MarkdownError);
				expect(error).toMatchObject({ file: '<options>', line: 1, column: 1 });
			});
		});
	}

	it('drew every table entry', () => {
		expect(seen.size).toBe(INVALID.length);
	});
});
