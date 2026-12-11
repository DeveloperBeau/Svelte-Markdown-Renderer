/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import type { LayoutNode, LayoutRule } from '../src/entities/layout.js';
import { MarkdownError } from '../src/entities/MarkdownError.js';
import type { Block, Inline, PropValue, ScriptImport } from '../src/entities/tree.js';
import {
	applyLayout,
	GROUP_ELEMENTS,
	leadParagraph,
	MAX_LAYOUT_DEPTH,
	MAX_LAYOUT_NODES,
	wrapSections,
	type LayoutLimits
} from '../src/domain/layout.js';
import { parseMarkdown } from '../src/domain/parse.js';

const ALLOWED =
	'section, article, aside, div, header, footer, main, nav, figure, details, address, hgroup, search';
const IMPORTS: ScriptImport[] = [{ local: 'Icon', imported: 'default', from: './Icon.svelte' }];
const LIMITS: LayoutLimits = { headingLevels: { min: 2, max: 3 }, imports: IMPORTS };
const website = (): LayoutRule[] => [leadParagraph(), wrapSections({ level: 2, breakOn: ['Takeaway'] })];

const parse = (body: string) => parseMarkdown(body, 'post.md', 1).blocks;
const layout = (body: string, rules: readonly LayoutRule[] = website()) => applyLayout(parse(body), rules, 'post.md', LIMITS);

/** A compact view: groups as `{ element: [...] }`, headings as `h2`, components by name, other kinds by kind. */
function shape(nodes: readonly LayoutNode[]): unknown[] {
	return nodes.map((node) => {
		if (node.kind === 'group') return { [node.element]: shape(node.children) };
		if (node.kind === 'heading') return `h${node.level}`;
		if (node.kind === 'component') return node.name;
		return node.kind;
	});
}

const t = (value: string): Inline => ({ kind: 'text', value });
const para = (line = 1, column = 1, value = 'x'): Block => ({ kind: 'paragraph', children: [t(value)], line, column });
const heading = (level: 1 | 2 | 3, line = 1, column = 1): Block => ({ kind: 'heading', level, children: [t('h')], line, column });
const comp = (name: string, line = 1, column = 1): Block => ({ kind: 'component', name, props: new Map(), children: null, line, column });

describe('leadParagraph', () => {
	it('turns the first top-level paragraph into a lead at its position', () => {
		const nodes = [heading(2, 1), para(3, 1, 'one'), para(5, 1, 'two')];
		expect(leadParagraph()(nodes)).toEqual([nodes[0], { kind: 'lead', block: nodes[1], line: 3, column: 1 }, nodes[2]]);
	});

	it('changes nothing when there is no paragraph', () => {
		const nodes = [heading(2), comp('Note', 3)];
		expect(leadParagraph()(nodes)).toEqual(nodes);
	});

	it('skips a paragraph inside a group or quote', () => {
		const group: LayoutNode = { kind: 'group', element: 'section', children: [para(2)], line: 1, column: 1 };
		const quote: Block = { kind: 'quote', children: [para(4, 3)], line: 4, column: 1 };
		expect(leadParagraph()([group, quote])).toEqual([group, quote]);
	});
});

describe('wrapSections', () => {
	it('opens a group at each heading of the level, at the heading position', () => {
		const nodes = [para(1), heading(2, 3, 1), para(5), heading(3, 7), heading(2, 9, 2)];
		expect(wrapSections({ level: 2 })(nodes)).toEqual([
			nodes[0],
			{ kind: 'group', element: 'section', children: [nodes[1], nodes[2], nodes[3]], line: 3, column: 1 },
			{ kind: 'group', element: 'section', children: [nodes[4]], line: 9, column: 2 }
		]);
	});

	it('uses the element option', () => {
		expect(shape(wrapSections({ level: 3, element: 'article' })([heading(3), para()]))).toEqual([{ article: ['h3', 'paragraph'] }]);
	});

	it('keeps components without breakOn inside the group', () => {
		expect(shape(wrapSections({ level: 2 })([heading(2), comp('Takeaway')]))).toEqual([{ section: ['h2', 'Takeaway'] }]);
	});

	it('closes the group at a breaking component and keeps what follows at top level until the next heading', () => {
		const rule = wrapSections({ level: 2, breakOn: ['Takeaway'] });
		const nodes = [heading(2), para(), comp('Takeaway'), para(), heading(3), comp('Note'), heading(2), para()];
		expect(shape(rule(nodes))).toEqual([
			{ section: ['h2', 'paragraph'] },
			'Takeaway',
			'paragraph',
			'h3',
			'Note',
			{ section: ['h2', 'paragraph'] }
		]);
	});

	it('opens and closes groups only at headings and components, not at other nodes with level or name fields', () => {
		const rule = wrapSections({ level: 2, breakOn: ['Takeaway'] });
		const posing = [{ ...para(), level: 2 }, { ...para(), name: 'Takeaway' }] as LayoutNode[];
		expect(shape(rule([heading(2), ...posing]))).toEqual([{ section: ['h2', 'paragraph', 'paragraph'] }]);
	});

	it('does not change its input', () => {
		const nodes = [heading(2), para()];
		const before = structuredClone(nodes);
		wrapSections({ level: 2 })(nodes);
		expect(nodes).toEqual(before);
	});
});

describe('the website rules', () => {
	const FIXTURE = [
		'Intro paragraph.',
		'',
		'Second paragraph.',
		'',
		'## One',
		'',
		'Alpha.',
		'',
		'### Sub',
		'',
		'Beta.',
		'',
		'<Takeaway>',
		'Key point.',
		'</Takeaway>',
		'',
		'After the takeaway.',
		'',
		'### Loose',
		'',
		'## Two',
		'',
		'Gamma.'
	].join('\n');

	it('puts the lead first, a section per ##, and the Takeaway with what follows at top level', () => {
		expect(shape(layout(FIXTURE))).toEqual([
			'lead',
			'paragraph',
			{ section: ['h2', 'paragraph', 'h3', 'paragraph'] },
			'Takeaway',
			'paragraph',
			'h3',
			{ section: ['h2', 'paragraph'] }
		]);
	});

	it('gives the lead and the groups their first node position', () => {
		const out = layout(FIXTURE);
		expect(out.filter((node) => node.kind === 'lead' || node.kind === 'group').map((n) => [n.kind, n.line, n.column])).toEqual([
			['lead', 1, 1],
			['group', 5, 1],
			['group', 21, 1]
		]);
	});

	it('handles a document with no paragraph', () => {
		expect(shape(layout('## A\n\n<Note />'))).toEqual([{ section: ['h2', 'Note'] }]);
	});

	it('handles a Takeaway as the first block', () => {
		expect(shape(layout('<Takeaway />\n\nText.\n\n## A\n\nMore.'))).toEqual(['Takeaway', 'lead', { section: ['h2', 'paragraph'] }]);
	});

	it('handles two breaking components in a row', () => {
		expect(shape(layout('## A\n\nx\n\n<Takeaway />\n\n<Takeaway />\n\ny'))).toEqual([
			{ section: ['h2', 'lead'] },
			'Takeaway',
			'Takeaway',
			'paragraph'
		]);
	});

	it('keeps a ### inside the section', () => {
		expect(shape(layout('## A\n\n### B\n\nx'))).toEqual([{ section: ['h2', 'h3', 'lead'] }]);
	});

	it('does not break on a component inside a quote', () => {
		const quote: Block = { kind: 'quote', children: [comp('Takeaway', 3, 3)], line: 3, column: 1 };
		const out = applyLayout([heading(2), quote, para(5)], website(), 'post.md', LIMITS);
		expect(shape(out)).toEqual([{ section: ['h2', 'quote', 'lead'] }]);
	});

	it('keeps every block of a document using every kind, in order', () => {
		const body = [
			'<script>',
			"import Icon from './Icon.svelte';",
			'</script>',
			'',
			'Lead with **bold**, *em*, `code`, [a link](https://x.dev) and ![alt](i.png).',
			'',
			'## Head',
			'',
			'- a',
			'- b',
			'',
			'Between.',
			'',
			'1. one',
			'',
			'> quoted',
			'',
			'```c++',
			'x',
			'```',
			'',
			'```',
			'y',
			'```',
			'',
			'---',
			'',
			'<Note kind="a" n={1.5} on={true} flag icon={Icon}>',
			'child',
			'</Note>',
			'',
			'### Deeper',
			'',
			'<Takeaway />'
		].join('\n');
		const doc = parseMarkdown(body, 'post.md', 1);
		const out = applyLayout(doc.blocks, website(), 'post.md', { headingLevels: LIMITS.headingLevels, imports: doc.script?.imports ?? [] });
		const flat = (nodes: readonly LayoutNode[]): LayoutNode[] =>
			nodes.flatMap((n) => (n.kind === 'group' ? flat(n.children) : n.kind === 'lead' ? [n.block] : [n]));
		expect(flat(out)).toEqual(doc.blocks);
		expect(shape(out)).toEqual([
			'lead',
			{ section: ['h2', 'list', 'paragraph', 'list', 'quote', 'codeBlock', 'codeBlock', 'rule', 'Note', 'h3'] },
			'Takeaway'
		]);
	});
});

describe('applyLayout', () => {
	it('returns the input when there are no rules', () => {
		const nodes = parse('Text.\n\n## A');
		expect(applyLayout(nodes, [], 'post.md', LIMITS)).toEqual(nodes);
	});

	it('passes a copy of each output to the next rule and returns the last copy', () => {
		const first = [para()];
		const seen: (readonly LayoutNode[])[] = [];
		const out = applyLayout(
			[],
			[
				() => first,
				(nodes) => {
					seen.push(nodes);
					return [...nodes];
				}
			],
			'post.md',
			LIMITS
		);
		expect(seen[0]).toEqual(first);
		expect(seen[0]).not.toBe(first);
		expect((seen[0] as LayoutNode[])[0]).not.toBe(first[0]);
		expect(out).toEqual(first);
		expect(out[0]).not.toBe(first[0]);
	});

	it('accepts nested groups, a lead in a group and the edges of the heading range', () => {
		const lead: LayoutNode = { kind: 'lead', block: para(2) as Block & { kind: 'paragraph' }, line: 2, column: 1 };
		const inner: LayoutNode = { kind: 'group', element: 'article', children: [lead, heading(3)], line: 1, column: 1 };
		const nodes: LayoutNode[] = [{ kind: 'group', element: 'section', children: [heading(2), inner], line: 1, column: 1 }];
		expect(applyLayout([], [() => nodes], 'post.md', LIMITS)).toEqual(nodes);
	});

	it('accepts the code block languages the pattern allows', () => {
		for (const lang of ['ts', 'c++', 'c#', 'a.b', 'x-y', 'A_1']) {
			const node: Block = { kind: 'codeBlock', lang, value: '', line: 1, column: 1 };
			expect(applyLayout([], [() => [node]], 'post.md', LIMITS)).toEqual([node]);
		}
	});
});

/** Runs a rule returning `output` after `index` identity rules; returns the error's position and message. */
function fails(output: unknown, index = 0, limits: LayoutLimits = LIMITS): [number, number, string] {
	const rules: LayoutRule[] = [...Array.from({ length: index }, (): LayoutRule => (nodes) => [...nodes]), () => output as LayoutNode[]];
	try {
		applyLayout([para()], rules, 'post.md', limits);
	} catch (error) {
		expect(error).toBeInstanceOf(MarkdownError);
		expect((error as MarkdownError).file).toBe('post.md');
		const { line, column, message } = error as MarkdownError;
		return [line, column, message];
	}
	throw new Error('expected a MarkdownError');
}

const one = (node: unknown) => fails([node]);
const prop = (value: unknown, name = 'x') => one({ kind: 'component', name: 'Note', props: new Map([[name, value]]), children: null, line: 4, column: 2 });
const at = (line: number, column: number) => ({ line, column });

/** A group whose `element` getter returns `first` on the first read and `then` on every later read. */
function flipping(first: string, then: string): unknown {
	let reads = 0;
	return {
		kind: 'group',
		get element() {
			reads++;
			return reads === 1 ? first : then;
		},
		children: [para(2)],
		line: 1,
		column: 1
	};
}

describe('applyLayout: review focus 5, each corruption names the rule', () => {
	it('rejects an unknown kind', () => {
		expect(one({ kind: 'table', line: 4, column: 2 })).toEqual([4, 2, 'layout rule 0: Expected a known block kind, but found "table".']);
		expect(fails([{ kind: 'table', line: 4, column: 2 }], 2)[2]).toBe('layout rule 2: Expected a known block kind, but found "table".');
	});

	it('rejects a group with children: null', () => {
		expect(one({ kind: 'group', element: 'section', children: null, line: 3, column: 1 })).toEqual([
			3,
			1,
			'layout rule 0: Expected group children to be an array.'
		]);
	});

	it.each([
		'section onclick',
		'Section',
		'',
		'script',
		'style',
		'iframe',
		'noscript',
		'xmp',
		'plaintext',
		'template',
		'svg',
		'math',
		'base',
		'meta',
		'link',
		'form'
	])(
		'rejects the group element %j',
		(element) => {
			expect(one({ kind: 'group', element, children: [], line: 3, column: 1 })).toEqual([
				3,
				1,
				`layout rule 0: Expected a group element from ${ALLOWED}, but found ${JSON.stringify(element)}.`
			]);
		}
	);

	it('rejects a group element that is not a string', () => {
		expect(one({ kind: 'group', element: ['section'], children: [], line: 3, column: 1 })).toEqual([
			3,
			1,
			'layout rule 0: Expected group element to be a string.'
		]);
	});

	it.each([9, 1, 4, 2.5, '2'])('rejects heading level %j', (level) => {
		expect(one({ kind: 'heading', level, children: [], line: 2, column: 1 })).toEqual([
			2,
			1,
			`layout rule 0: Expected a heading level from 2 to 3, but found ${String(level)}.`
		]);
	});

	it('takes the heading range from the limits', () => {
		const limits = { headingLevels: { min: 1, max: 6 }, imports: [] };
		expect(applyLayout([], [() => [heading(2)]], 'post.md', limits)).toHaveLength(1);
		expect(fails([{ ...heading(2), level: 1 }], 0, { headingLevels: { min: 2, max: 6 }, imports: [] })[2]).toContain('from 2 to 6');
	});

	it.each(['x" onload', '"x', 'a b', ''])('rejects code block language %j', (lang) => {
		expect(one({ kind: 'codeBlock', lang, value: '', line: 6, column: 1 })).toEqual([
			6,
			1,
			`layout rule 0: Expected a code block language matching /^[\\w+#.-]+$/ or null, but found ${JSON.stringify(lang)}.`
		]);
	});

	it('rejects a code block language that is not a string or null', () => {
		expect(one({ kind: 'codeBlock', lang: 1, value: '', line: 6, column: 1 })[2]).toBe('layout rule 0: Expected code block lang to be a string.');
		expect(one({ kind: 'codeBlock', lang: undefined, value: '', line: 6, column: 1 })[2]).toBe(
			'layout rule 0: Expected code block lang to be a string.'
		);
	});

	it.each(['A onload', 'a', 'Smr__X', ''])('rejects component name %j', (name) => {
		expect(one({ ...comp(name), line: 4, column: 2 })).toEqual([
			4,
			2,
			`layout rule 0: Expected a component name matching /^[A-Z][A-Za-z0-9_]*$/ not starting with "Smr__", but found ${JSON.stringify(name)}.`
		]);
	});

	it.each(['x={1} y', '1a', 'on:click', 'children', '__proto__', 'constructor', 'prototype'])('rejects prop name %j', (name) => {
		expect(prop({ kind: 'boolean', value: true, line: 4, column: 8 }, name)).toEqual([
			4,
			2,
			`layout rule 0: Expected a prop name matching /^[A-Za-z_$][\\w$]*$/ other than children, __proto__, constructor or prototype, but found ${JSON.stringify(name)}.`
		]);
	});

	it('rejects a prop name that is not a string', () => {
		expect(prop({ kind: 'boolean', value: true, line: 4, column: 8 }, ['x'] as unknown as string)[2]).toBe(
			'layout rule 0: Expected a prop name matching /^[A-Za-z_$][\\w$]*$/ other than children, __proto__, constructor or prototype, but found ["x"].'
		);
	});

	it('rejects a non-array return', () => {
		expect(fails({ nodes: [] })).toEqual([1, 1, 'layout rule 0: Expected the rule to return an array of nodes.']);
		expect(fails(undefined, 1)).toEqual([1, 1, 'layout rule 1: Expected the rule to return an array of nodes.']);
	});

	it('rejects a node holding a function or a proxy: the output is not cloneable', () => {
		expect(one({ ...para(), handler: () => 1 })).toEqual([1, 1, 'layout rule 0: output is too deep or not cloneable']);
		expect(fails([new Proxy(para(), {})], 1)).toEqual([1, 1, 'layout rule 1: output is too deep or not cloneable']);
	});

	it('reads a getter once: the copy holds one value and validation sees it', () => {
		const out = applyLayout([], [() => [flipping('section', 'script onload')] as LayoutNode[]], 'post.md', LIMITS);
		expect((out[0] as { element: string }).element).toBe('section');
		expect(Object.getOwnPropertyDescriptor(out[0], 'element')?.value).toBe('section');
		expect(fails([flipping('script onload', 'section')])).toEqual([
			1,
			1,
			`layout rule 0: Expected a group element from ${ALLOWED}, but found "script onload".`
		]);
	});
});

describe('applyLayout: well-formed fields', () => {
	it('rejects a node that is not an object', () => {
		expect(one(null)).toEqual([1, 1, 'layout rule 0: Expected a node object.']);
		expect(one('paragraph')).toEqual([1, 1, 'layout rule 0: Expected a node object.']);
		expect(one(undefined)).toEqual([1, 1, 'layout rule 0: Expected a node object.']);
		expect(one({ kind: 'group', element: 'section', children: [7], line: 3, column: 2 })).toEqual([3, 2, 'layout rule 0: Expected a node object.']);
	});

	it.each([
		[{ line: 0, column: 1 }],
		[{ line: 1, column: 0 }],
		[{ line: 1.5, column: 1 }],
		[{ line: '1', column: 1 }],
		[{ column: 1 }],
		[{ line: 1 }]
	])('rejects a node without a positive whole line and column: %j', (pos) => {
		const node = { kind: 'paragraph', children: [], ...pos };
		expect(fails([{ kind: 'group', element: 'section', children: [node], line: 3, column: 2 }])).toEqual([
			3,
			2,
			'layout rule 0: Expected a "paragraph" node to carry a numeric line and column.'
		]);
	});

	it('requires positions on groups, leads, links, images and prop values', () => {
		const message = (kind: string) => `layout rule 0: Expected a "${kind}" node to carry a numeric line and column.`;
		expect(one({ kind: 'group', element: 'section', children: [] })).toEqual([1, 1, message('group')]);
		expect(one({ kind: 'lead', block: para() })).toEqual([1, 1, message('lead')]);
		expect(one({ ...para(3, 2), children: [{ kind: 'link', href: 'x', children: [] }] })).toEqual([3, 2, message('link')]);
		expect(one({ ...para(3, 2), children: [{ kind: 'image', src: 'x', alt: '' }] })).toEqual([3, 2, message('image')]);
		expect(prop({ kind: 'string', value: 'v' })).toEqual([4, 2, message('string')]);
	});

	it('rejects a lead that does not hold a paragraph', () => {
		expect(one({ kind: 'lead', block: heading(2), line: 5, column: 1 })).toEqual([5, 1, 'layout rule 0: Expected a lead to hold a paragraph.']);
		expect(one({ kind: 'lead', block: null, line: 5, column: 1 })).toEqual([5, 1, 'layout rule 0: Expected a node object.']);
		expect(one({ kind: 'lead', block: { kind: 'paragraph', children: null, line: 5, column: 1 }, line: 5, column: 1 })[2]).toBe(
			'layout rule 0: Expected inline content to be an array.'
		);
	});

	it('rejects a group or lead where only blocks belong', () => {
		const group = { kind: 'group', element: 'section', children: [], line: 2, column: 3 };
		expect(one({ kind: 'quote', children: [group], line: 2, column: 1 })).toEqual([
			2,
			3,
			'layout rule 0: Expected a known block kind, but found "group".'
		]);
	});

	it('checks inline content', () => {
		const inline = (node: unknown) => one({ ...para(3, 2), children: [node] });
		expect(inline({ kind: 'span' })).toEqual([3, 2, 'layout rule 0: Expected a known inline kind, but found "span".']);
		expect(inline(null)).toEqual([3, 2, 'layout rule 0: Expected a node object.']);
		expect(inline({ kind: 'text', value: 1 })).toEqual([3, 2, 'layout rule 0: Expected text value to be a string.']);
		expect(inline({ kind: 'code', value: null })).toEqual([3, 2, 'layout rule 0: Expected code value to be a string.']);
		expect(inline({ kind: 'strong', children: 'x' })).toEqual([3, 2, 'layout rule 0: Expected inline content to be an array.']);
		expect(inline({ kind: 'em', children: [{ kind: 'text' }] })).toEqual([3, 2, 'layout rule 0: Expected text value to be a string.']);
		const link = { kind: 'link', href: 'x', children: [], line: 3, column: 9 };
		expect(inline({ ...link, href: 1 })).toEqual([3, 9, 'layout rule 0: Expected link href to be a string.']);
		expect(inline({ ...link, children: [{ kind: 'x' }] })).toEqual([3, 9, 'layout rule 0: Expected a known inline kind, but found "x".']);
		const image = { kind: 'image', src: 'i.png', alt: '', line: 3, column: 9 };
		expect(inline({ ...image, src: undefined })).toEqual([3, 9, 'layout rule 0: Expected image src to be a string.']);
		expect(inline({ ...image, alt: 0 })).toEqual([3, 9, 'layout rule 0: Expected image alt to be a string.']);
		expect(one({ kind: 'paragraph', line: 3, column: 2 })).toEqual([3, 2, 'layout rule 0: Expected inline content to be an array.']);
	});

	it('checks heading, list, quote and code block fields', () => {
		expect(one({ ...heading(2, 2, 1), children: {} })[2]).toBe('layout rule 0: Expected inline content to be an array.');
		const list = { kind: 'list', ordered: false, items: [[t('a')]], line: 2, column: 1 };
		expect(one({ ...list, ordered: 'no' })).toEqual([2, 1, 'layout rule 0: Expected list ordered to be a boolean.']);
		expect(one({ ...list, items: null })).toEqual([2, 1, 'layout rule 0: Expected list items to be an array.']);
		expect(one({ ...list, items: [null] })).toEqual([2, 1, 'layout rule 0: Expected inline content to be an array.']);
		expect(one({ ...list, items: [[{ kind: 'x' }]] })[2]).toBe('layout rule 0: Expected a known inline kind, but found "x".');
		expect(one({ kind: 'quote', children: 'x', line: 2, column: 1 })).toEqual([2, 1, 'layout rule 0: Expected quote children to be an array.']);
		expect(one({ kind: 'codeBlock', lang: null, value: 1, line: 6, column: 1 })).toEqual([
			6,
			1,
			'layout rule 0: Expected code block value to be a string.'
		]);
		const rule: Block = { kind: 'rule', line: 6, column: 1 };
		expect(applyLayout([], [() => [rule]], 'post.md', LIMITS)).toEqual([rule]);
	});
});

describe('applyLayout: components', () => {
	it('rejects a component name that is not a string', () => {
		expect(one({ ...comp('Note', 4, 2), name: 7 })).toEqual([4, 2, 'layout rule 0: Expected component name to be a string.']);
	});

	it('rejects props that are not a Map', () => {
		expect(one({ ...comp('Note', 4, 2), props: { x: 1 } })).toEqual([4, 2, 'layout rule 0: Expected component props to be a Map.']);
	});

	it('checks component children', () => {
		expect(one({ ...comp('Note', 4, 2), children: 'x' })).toEqual([4, 2, 'layout rule 0: Expected inline content to be an array.']);
		expect(one({ ...comp('Note', 4, 2), children: undefined })).toEqual([4, 2, 'layout rule 0: Expected inline content to be an array.']);
		expect(one({ ...comp('Note', 4, 2), children: [{ kind: 'x' }] })[2]).toBe('layout rule 0: Expected a known inline kind, but found "x".');
	});

	it('checks each prop value', () => {
		const p = at(4, 8);
		expect(prop(null)).toEqual([4, 2, 'layout rule 0: Expected a node object.']);
		expect(prop({ kind: 'regex', ...p })).toEqual([4, 8, 'layout rule 0: Expected a known prop value kind, but found "regex".']);
		expect(prop({ kind: 'string', value: 1, ...p })).toEqual([4, 8, 'layout rule 0: Expected prop "x" value to be a string.']);
		for (const value of [Infinity, -Infinity, NaN, '1']) {
			expect(prop({ kind: 'number', value, ...p })).toEqual([4, 8, `layout rule 0: Expected a finite number for prop "x", but found ${String(value)}.`]);
		}
		expect(prop({ kind: 'boolean', value: 'true', ...p })).toEqual([4, 8, 'layout rule 0: Expected a boolean for prop "x".']);
		expect(prop({ kind: 'identifier', name: 'Other', ...p })).toEqual([4, 8, 'layout rule 0: Expected "Other" to be imported in the <script>.']);
	});

	it('accepts every prop value kind', () => {
		const props = new Map<string, PropValue>([
			['s', { kind: 'string', value: 'v', line: 1, column: 1 }],
			['n', { kind: 'number', value: -1.5, line: 1, column: 1 }],
			['b', { kind: 'boolean', value: false, line: 1, column: 1 }],
			['i', { kind: 'identifier', name: 'Icon', line: 1, column: 1 }]
		]);
		const node: Block = { kind: 'component', name: 'Note', props, children: [t('c')], line: 1, column: 1 };
		expect(applyLayout([], [() => [node]], 'post.md', LIMITS)).toEqual([node]);
	});
});

describe('wrapSections: shallower headings', () => {
	it('closes the section at a shallower heading, which stays at top level until the next heading of the level', () => {
		const rule = wrapSections({ level: 2 });
		const nodes = [heading(2), para(), heading(1, 5), para(), heading(3), heading(2, 9), para()];
		expect(shape(rule(nodes))).toEqual([{ section: ['h2', 'paragraph'] }, 'h1', 'paragraph', 'h3', { section: ['h2', 'paragraph'] }]);
	});

	it('closes at `# B` with a 1 to 6 heading range', () => {
		const limits = { headingLevels: { min: 1, max: 6 }, imports: [] };
		const blocks = parseMarkdown('## A\n\n# B\n\nText.', 'post.md', 1, limits);
		expect(shape(applyLayout(blocks.blocks, website(), 'post.md', limits))).toEqual([{ section: ['h2'] }, 'h1', 'lead']);
	});
});

describe('applyLayout: group elements', () => {
	it('exports the allowlist', () => {
		expect([...GROUP_ELEMENTS].join(', ')).toBe(ALLOWED);
	});

	it.each(['figcaption', 'summary'])('rejects %s, which needs a particular parent', (element) => {
		const node = { kind: 'group', element, children: [para()], line: 2, column: 3 };
		expect(one(node)).toEqual([2, 3, `layout rule 0: Expected a group element from ${ALLOWED}, but found "${element}".`]);
	});

	it.each([...GROUP_ELEMENTS])('accepts the group element %s', (element) => {
		const node: LayoutNode = { kind: 'group', element, children: [para()], line: 1, column: 1 };
		expect(applyLayout([], [() => [node]], 'post.md', LIMITS)).toEqual([node]);
	});
});

describe('applyLayout: cycles and depth', () => {
	it('rejects a group that contains itself', () => {
		const group = { kind: 'group', element: 'section', children: [] as unknown[], line: 3, column: 2 };
		group.children.push(para(), group);
		expect(one(group)).toEqual([3, 2, 'layout rule 0: Expected a tree, but a node contains itself.']);
	});

	it('rejects inline content, a quote and a lead that contain themselves', () => {
		const strong = { kind: 'strong', children: [] as unknown[] };
		strong.children.push(strong);
		expect(one({ ...para(4, 1), children: [strong] })).toEqual([4, 1, 'layout rule 0: Expected a tree, but a node contains itself.']);
		const quote = { kind: 'quote', children: [] as unknown[], line: 5, column: 1 };
		quote.children.push(quote);
		expect(one(quote)).toEqual([5, 1, 'layout rule 0: Expected a tree, but a node contains itself.']);
		const lead: Record<string, unknown> = { kind: 'lead', line: 6, column: 1 };
		lead.block = lead;
		expect(one(lead)).toEqual([6, 1, 'layout rule 0: Expected a tree, but a node contains itself.']);
	});

	it('accepts one node used twice side by side, and rebuilds each use', () => {
		const shared = para(2);
		const out = applyLayout([], [() => [shared, { kind: 'group', element: 'div', children: [shared], line: 1, column: 1 }]], 'post.md', LIMITS);
		expect(out).toEqual([shared, { kind: 'group', element: 'div', children: [shared], line: 1, column: 1 }]);
		expect(out[0]).not.toBe((out[1] as { children: LayoutNode[] }).children[0]);
	});

	it('counts a shared node once per use against the node budget', () => {
		const shared = { kind: 'paragraph', children: [], line: 1, column: 1 };
		expect(MAX_LAYOUT_NODES).toBe(100000);
		expect(applyLayout([], [() => Array(100000).fill(shared)], 'post.md', LIMITS)).toHaveLength(100000);
		expect(fails(Array(100001).fill(shared))).toEqual([1, 1, 'layout rule 0: Expected at most 100000 nodes.']);
	});

	/** `depth` nodes nested in one another: groups around a paragraph. */
	function nested(depth: number): LayoutNode {
		let node: LayoutNode = { kind: 'paragraph', children: [], line: 1, column: 1 };
		for (let k = 1; k < depth; k++) node = { kind: 'group', element: 'div', children: [node], line: 1, column: 1 };
		return node;
	}

	it(`accepts nodes nested ${MAX_LAYOUT_DEPTH} deep and rejects one more`, () => {
		expect(MAX_LAYOUT_DEPTH).toBe(256);
		expect(applyLayout([], [() => [nested(256)]], 'post.md', LIMITS)).toEqual([nested(256)]);
		expect(fails([nested(257)])).toEqual([1, 1, 'layout rule 0: Expected nodes nested at most 256 deep.']);
	});

	it('reports output too deep to copy', () => {
		expect(fails([nested(100_000)])).toEqual([1, 1, 'layout rule 0: output is too deep or not cloneable']);
	});
});

describe('applyLayout: a rule that throws', () => {
	const throwing = (thrown: unknown): LayoutRule => () => {
		throw thrown;
	};

	it('wraps an Error with the file and rule index', () => {
		expect(() => applyLayout([], [(n) => [...n], throwing(new TypeError('boom'))], 'post.md', LIMITS)).toThrow(
			expect.objectContaining({
				name: 'MarkdownError',
				file: 'post.md',
				line: 1,
				column: 1,
				message: 'layout rule 1: Expected the rule to return nodes, but it threw: boom'
			})
		);
	});

	it('wraps a thrown value that is not an Error', () => {
		expect(() => applyLayout([], [throwing('plain')], 'post.md', LIMITS)).toThrow(
			'layout rule 0: Expected the rule to return nodes, but it threw: plain'
		);
		expect(() => applyLayout([], [throwing({ message: 'not an error' })], 'post.md', LIMITS)).toThrow(
			'layout rule 0: Expected the rule to return nodes, but it threw: [object Object]'
		);
	});

	it('rethrows a MarkdownError unchanged', () => {
		const error = new MarkdownError('other.md', 7, 3, 'inner');
		let caught: unknown;
		try {
			applyLayout([], [throwing(error)], 'post.md', LIMITS);
		} catch (e) {
			caught = e;
		}
		expect(caught).toBe(error);
		expect(error.message).toBe('inner');
	});
});

describe('applyLayout: rebuilds nodes from known fields', () => {
	/** A copy with `extra: 'x'` on every object, including prop values inside Maps. */
	function dirty(value: unknown): unknown {
		if (Array.isArray(value)) return value.map(dirty);
		if (value instanceof Map) return new Map([...value].map(([k, v]) => [k, dirty(v)]));
		if (typeof value !== 'object' || value === null) return value;
		return { ...Object.fromEntries(Object.entries(value).map(([k, v]) => [k, dirty(v)])), extra: 'x' };
	}

	it('drops an extra field from every node kind', () => {
		const props = new Map<string, PropValue>([
			['s', { kind: 'string', value: 'v', line: 1, column: 1 }],
			['n', { kind: 'number', value: 2, line: 1, column: 1 }],
			['b', { kind: 'boolean', value: true, line: 1, column: 1 }],
			['i', { kind: 'identifier', name: 'Icon', line: 1, column: 1 }]
		]);
		const inlines: Inline[] = [
			t('a'),
			{ kind: 'code', value: 'c' },
			{ kind: 'strong', children: [t('s')] },
			{ kind: 'em', children: [t('e')] },
			{ kind: 'link', href: '/x', children: [t('l')], line: 1, column: 1 },
			{ kind: 'image', src: 'i.png', alt: 'i', line: 1, column: 1 }
		];
		const clean: LayoutNode[] = [
			{ kind: 'lead', block: { kind: 'paragraph', children: inlines, line: 1, column: 1 }, line: 1, column: 1 },
			{
				kind: 'group',
				element: 'section',
				line: 2,
				column: 1,
				children: [
					{ kind: 'heading', level: 2, children: [t('h')], line: 2, column: 1 },
					{ kind: 'list', ordered: true, items: [[t('i')]], line: 3, column: 1 },
					{ kind: 'quote', children: [para(4)], line: 4, column: 1 },
					{ kind: 'codeBlock', lang: 'ts', value: 'x', line: 5, column: 1 },
					{ kind: 'codeBlock', lang: null, value: 'y', line: 6, column: 1 },
					{ kind: 'rule', line: 7, column: 1 },
					{ kind: 'component', name: 'Note', props, children: [t('c')], line: 8, column: 1 },
					{ kind: 'component', name: 'Note', props: new Map(), children: null, line: 9, column: 1 }
				]
			}
		];
		const input = dirty(clean);
		expect(JSON.stringify(input)).toContain('"extra":"x"');
		expect(applyLayout([], [() => input as LayoutNode[]], 'post.md', LIMITS)).toEqual(clean);
	});
});

describe('applyLayout: node budget', () => {
	const paragraphs = (count: number) => Array.from({ length: count }, () => ({ kind: 'paragraph', children: [], line: 1, column: 1 }));

	it('accepts exactly the budget of distinct nodes and rejects one more', () => {
		expect(applyLayout([], [() => paragraphs(100000) as LayoutNode[]], 'post.md', LIMITS)).toHaveLength(100000);
		expect(fails(paragraphs(100001), 1)).toEqual([1, 1, 'layout rule 1: Expected at most 100000 nodes.']);
	});

	it('counts inline content, prop values and a lead paragraph once each', () => {
		const lead = { kind: 'lead', block: { ...para(), children: [t('a'), t('b')] }, line: 1, column: 1 };
		const props = new Map([['x', { kind: 'boolean', value: true, line: 1, column: 1 }]]);
		const note = { kind: 'component', name: 'Note', props, children: [t('c')], line: 1, column: 1 };
		const rest = (count: number) => paragraphs(count);
		expect(applyLayout([], [() => [lead, note, ...rest(100000 - 7)] as LayoutNode[]], 'post.md', LIMITS)).toHaveLength(100000 - 5);
		expect(fails([lead, note, ...rest(100000 - 6)])[2]).toBe('layout rule 0: Expected at most 100000 nodes.');
	});

	/** A chain of `depth` groups, each holding the next one twice, around a paragraph: `depth + 1` objects. */
	function doubling(depth: number): unknown {
		let node: unknown = { kind: 'paragraph', children: [], line: 1, column: 1 };
		for (let k = 0; k < depth; k++) node = { kind: 'group', element: 'div', children: [node, node], line: 1, column: 1 };
		return node;
	}

	it.each([24, 40])('rejects a [x, x] chain %i deep quickly', (depth) => {
		const start = performance.now();
		expect(fails([doubling(depth)])).toEqual([1, 1, 'layout rule 0: Expected at most 100000 nodes.']);
		expect(performance.now() - start).toBeLessThan(1000);
	});

	it('keeps accepting small reuse', () => {
		expect(applyLayout([], [() => [doubling(10)] as LayoutNode[]], 'post.md', LIMITS)).toHaveLength(1);
	});
});

describe('applyLayout: a thrown value that can not be shown', () => {
	const run = (thrown: unknown) => () =>
		applyLayout(
			[],
			[
				() => {
					throw thrown;
				}
			],
			'post.md',
			LIMITS
		);

	it('uses a fixed text for an object without a prototype', () => {
		expect(run(Object.create(null))).toThrow('layout rule 0: Expected the rule to return nodes, but it threw: a value that could not be shown');
	});

	it('uses a fixed text when toString throws', () => {
		const value = {
			toString() {
				throw new Error('no');
			}
		};
		expect(run(value)).toThrow('layout rule 0: Expected the rule to return nodes, but it threw: a value that could not be shown');
		expect(run(value)).toThrow(MarkdownError);
	});
});
