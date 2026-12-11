/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import type { ElementKind, ElementTarget } from '../src/entities/elements.js';
import type { MarkdownDocument } from '../src/entities/tree.js';
import { DEFAULT_ELEMENTS } from '../src/domain/elements.js';
import { applyLayout, leadParagraph, wrapSections } from '../src/domain/layout.js';
import { parseMarkdown } from '../src/domain/parse.js';
import { renderSvelte } from '../src/domain/render.js';
import { DEFAULT_SCHEMES } from '../src/domain/url.js';
import { blockText, collapse, inlineText, validDocument, type ModelBlock } from './fuzz/generate.js';
import { fuzzSeeds, pick, prng, type Random } from './fuzz/prng.js';
import { between, oneIn, some } from './fuzz/rng.js';
import { blockTexts } from './helpers/htmlText.js';
import { fixture, renderGenerated, useRenderCleanup } from './helpers/renderGenerated.js';

useRenderCleanup();

const DOCUMENTS = 20;
const FILE = 'post.md';

const props = (names: string) => `<script>\n\tlet { ${names} } = $props();\n</script>\n\n`;
/** Transparent fixtures: they render only their children (or an image), adding no text. */
const SOURCES = {
	Pass: `${props('children')}{@render children?.()}\n`,
	Block: `${props('children')}<div data-block>{@render children?.()}</div>\n`,
	Pre: `${props('children')}<pre>{@render children?.()}</pre>\n`,
	Image: `${props('src, alt')}<img {src} {alt} />\n`,
	Sizes: '<svelte:options runes={true} />\n<script module>\n\texport const size = 1;\n</script>\n'
};
type Fixture = keyof typeof SOURCES;

/** The fixture each kind may map to, chosen so the text oracle still reads one block per model block. */
const KIND_FIXTURES: Record<ElementKind, Fixture> = {
	body: 'Pass',
	lead: 'Block',
	group: 'Pass',
	heading: 'Block',
	paragraph: 'Block',
	list: 'Pass',
	listItem: 'Block',
	quote: 'Block',
	codeBlock: 'Pre',
	rule: 'Pass',
	strong: 'Pass',
	em: 'Pass',
	code: 'Pass',
	link: 'Pass',
	image: 'Image'
};
/** Mapped in every document: the layout output always reaches these. */
const ALWAYS: readonly ElementKind[] = ['group', 'lead'];
/** The generator's script specifiers, and the fixture standing in for each. */
const STUBS: readonly [string, Fixture][] = [
	['./Icon.svelte', 'Pass'],
	['$lib/sizes', 'Sizes'],
	['@scope/data/sub', 'Sizes']
];
const RULES = () => [leadParagraph(), wrapSections({ level: 2, breakOn: ['Takeaway'] })];
const METADATA_TEXT = ['</script>', '<!--', '{x}', '}', '`', ' ', ' ', '&amp;', '\\', 'plain'];

async function fixtures(): Promise<Record<Fixture, string>> {
	const entries = await Promise.all(
		(Object.keys(SOURCES) as Fixture[]).map(async (name) => [name, await fixture(name, SOURCES[name])] as const)
	);
	return Object.fromEntries(entries) as Record<Fixture, string>;
}

/** A random element map: each kind is its default tag or its fixture, and `group` and `lead` are always mapped. */
function elementMap(next: Random, from: Record<Fixture, string>): Record<ElementKind, ElementTarget> {
	const map = { ...DEFAULT_ELEMENTS };
	for (const kind of Object.keys(map) as ElementKind[]) {
		if (ALWAYS.includes(kind) || oneIn(next, 2)) {
			const name = KIND_FIXTURES[kind];
			map[kind] = { component: name, from: from[name] };
		}
	}
	return map;
}

/**
 * Points the post's script imports at the stub fixtures, so the compiled page can be imported, and makes the
 * generator's `p` rule global, since a page whose paragraphs are components has no `p` of its own to style.
 */
function stubbed(parsed: MarkdownDocument, from: Record<Fixture, string>): MarkdownDocument {
	const doc = { ...parsed, style: parsed.style?.replace('p {', ':global(p) {') ?? null };
	if (doc.script === null) return doc;
	let { source } = doc.script;
	for (const [specifier, name] of STUBS) source = source.replace(`'${specifier}'`, JSON.stringify(from[name]));
	const imports = doc.script.imports.map((binding) => {
		const stub = STUBS.find(([specifier]) => specifier === binding.from) as [string, Fixture];
		return { ...binding, from: from[stub[1]] };
	});
	return { ...doc, script: { ...doc.script, source, imports } };
}

/** The text oracle: one entry per block, list items one each, rules none, code blocks exactly. */
function expected(blocks: readonly ModelBlock[]): string[] {
	return blocks.flatMap((block) => {
		if (block.kind === 'rule') return [];
		if (block.kind === 'list') return block.items.map((item) => collapse(inlineText(item)));
		return [blockText(block)];
	});
}

describe('render fuzz: valid documents compile without warnings and render their model text', () => {
	for (const seed of fuzzSeeds()) {
		it(`seed ${seed}`, async () => {
			const next = prng(seed);
			const from = await fixtures();
			const components = new Map(['Note', 'Callout2', 'A_b'].map((name) => [name, { from: from.Block }]));
			const allowedSchemes = { link: DEFAULT_SCHEMES.link, image: [...DEFAULT_SCHEMES.image, 'mailto'] };
			const cases = Array.from({ length: DOCUMENTS }, () => {
				const { source, model } = validDocument(next);
				const doc = stubbed(parseMarkdown(source, FILE, between(next, 1, 30)), from);
				const limits = { headingLevels: { min: 2, max: 3 }, imports: doc.script?.imports ?? [] };
				const nodes = applyLayout(doc.blocks, RULES(), FILE, limits);
				const metadata = { title: some(next, 0, 4, () => pick(next, METADATA_TEXT)).join(' ') };
				const svelte = renderSvelte(doc, nodes, { elements: elementMap(next, from), components, allowedSchemes, metadata }, FILE);
				return { source, model, metadata, svelte };
			});
			const results = await renderGenerated(cases.map((entry) => entry.svelte));
			results.forEach((result, k) => {
				const { source, model, metadata, svelte } = cases[k] as (typeof cases)[number];
				const where = `seed ${seed}, document ${k}:\n${source}\n---\n${svelte}`;
				expect(svelte, where).not.toContain('{@html');
				if (source.includes('<style>')) expect(svelte, where).toContain('<style>\n\t:global(p) { color: red; }\n</style>\n');
				expect(result.warnings, where).toEqual([]);
				expect(result.runes, where).toBe(true);
				expect(result.metadata, where).toEqual(metadata);
				expect(blockTexts(result.body), where).toEqual(expected(model.blocks));
			});
		});
	}
});
