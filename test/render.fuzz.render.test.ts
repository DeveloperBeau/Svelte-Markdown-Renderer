/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import type { ElementKind, ElementTarget } from '../src/entities/elements.js';
import type { MarkdownDocument } from '../src/entities/tree.js';
import { allowedTags, DEFAULT_ELEMENTS } from '../src/domain/elements.js';
import { applyLayout, GROUP_ELEMENTS, leadParagraph, wrapSections } from '../src/domain/layout.js';
import { parseMarkdown } from '../src/domain/parse.js';
import { renderSvelte } from '../src/domain/render.js';
import { DEFAULT_SCHEMES } from '../src/domain/url.js';
import { blockText, collapse, inlineText, validDocument, type ModelBlock } from './fuzz/generate.js';
import { fuzzSeeds, pick, prng, type Random } from './fuzz/prng.js';
import { between, int, some } from './fuzz/rng.js';
import { blockTexts, type BlockTags } from './helpers/htmlText.js';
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

/**
 * Group elements a block kind may take in the fuzz: not `section`, which the layout rule uses for groups, and not
 * `div`, the default body, so an alternative block tag never matches the body.
 */
const ALTERNATIVES = [...GROUP_ELEMENTS].filter((tag) => tag !== 'section' && tag !== 'div');
/** Which alternative tag each block kind uses: body, the collapsed blocks, or the exact code block. */
const ROLE: Partial<Record<ElementKind, 'body' | 'block' | 'exact'>> = {
	body: 'body',
	lead: 'block',
	paragraph: 'block',
	quote: 'block',
	codeBlock: 'exact'
};

/**
 * A random element map. Each kind is its default tag, its fixture or (for block kinds) another allowed tag, and
 * `group` and `lead` are never their default. The three alternative tags (body, collapsed blocks, code block) are
 * distinct, so the returned `tags` tell the text oracle which of them to read as blocks, like their defaults.
 */
function elementMap(next: Random, from: Record<Fixture, string>): { elements: Record<ElementKind, ElementTarget>; tags: BlockTags } {
	const pool = [...ALTERNATIVES];
	const take = () => pool.splice(int(next, pool.length), 1)[0] as string;
	const alt = { body: take(), block: take(), exact: take() };
	const elements = { ...DEFAULT_ELEMENTS };
	for (const kind of Object.keys(elements) as ElementKind[]) {
		const role = ROLE[kind];
		const choice = int(next, role === undefined ? 2 : 3) + (ALWAYS.includes(kind) ? 1 : 0);
		if (choice === 1 || (choice === 2 && role === undefined)) {
			const name = KIND_FIXTURES[kind];
			elements[kind] = { component: name, from: from[name] };
		} else if (choice >= 2) {
			const tag = alt[role as keyof typeof alt];
			expect(allowedTags(kind)?.has(tag)).toBe(true);
			elements[kind] = { tag };
		}
	}
	return { elements, tags: { blocks: [alt.block], exact: [alt.exact] } };
}

/** Points the post's script imports at the stub fixtures, so the compiled page can be imported. */
function stubbed(doc: MarkdownDocument, from: Record<Fixture, string>): MarkdownDocument {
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

/** How many documents used an alternative block tag and an alternative code block tag, over all seeds. */
const used = { block: 0, exact: 0 };

describe('render fuzz: valid documents compile without warnings and render their model text', () => {
	for (const seed of fuzzSeeds()) {
		it(`seed ${seed}`, async () => {
			const next = prng(seed);
			const from = await fixtures();
			const components = new Map(['Note', 'Callout2', 'A_b'].map((name) => [name, { from: from.Block }]));
			const cases = Array.from({ length: DOCUMENTS }, () => {
				const { source, model } = validDocument(next);
				const doc = stubbed(parseMarkdown(source, FILE, between(next, 1, 30)), from);
				const limits = { headingLevels: { min: 2, max: 3 }, imports: doc.script?.imports ?? [] };
				const nodes = applyLayout(doc.blocks, RULES(), FILE, limits);
				const metadata = { title: some(next, 0, 4, () => pick(next, METADATA_TEXT)).join(' ') };
				const { elements, tags } = elementMap(next, from);
				const svelte = renderSvelte(doc, nodes, { elements, components, allowedSchemes: DEFAULT_SCHEMES, urlProps: ['href', 'src'], metadata }, FILE);
				return { source, model, metadata, svelte, tags };
			});
			for (const { svelte, tags } of cases) {
				if (svelte.includes(`<${tags.blocks?.[0] as string}>`)) used.block++;
				if (svelte.includes(`<${tags.exact?.[0] as string}><code>`)) used.exact++;
			}
			const results = await renderGenerated(cases.map((entry) => entry.svelte));
			results.forEach((result, k) => {
				const { source, model, metadata, svelte, tags } = cases[k] as (typeof cases)[number];
				const where = `seed ${seed}, document ${k}:\n${source}\n---\n${svelte}`;
				expect(svelte, where).not.toContain('{@html');
				if (source.includes('<style>')) expect(svelte, where).toContain('<style>\n\t:global(p) { color: red; }\n</style>\n');
				expect(svelte, where).not.toContain('<section>');
				expect(result.warnings, where).toEqual([]);
				expect(result.runes, where).toBe(true);
				expect(result.metadata, where).toEqual(metadata);
				expect(blockTexts(result.body, tags), where).toEqual(expected(model.blocks));
			});
		});
	}

	it('rendered alternative block and code block tags along the way', () => {
		expect(used.block).toBeGreaterThan(0);
		expect(used.exact).toBeGreaterThan(0);
	});
});
