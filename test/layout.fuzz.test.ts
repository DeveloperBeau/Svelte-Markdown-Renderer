/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import type { LayoutNode, LayoutRule } from '../src/entities/layout.js';
import { MarkdownError } from '../src/entities/MarkdownError.js';
import type { Block, Pos } from '../src/entities/tree.js';
import { applyLayout, leadParagraph, wrapSections, type LayoutLimits } from '../src/domain/layout.js';
import { parseMarkdown } from '../src/domain/parse.js';
import { validDocument } from './fuzz/generate.js';
import { fuzzIterations, fuzzSeeds, pick, prng, runSeeded, type Random } from './fuzz/prng.js';
import { between, int } from './fuzz/rng.js';

/** The website's rules, and the same rules with a generated component name that breaks sections. */
const WEBSITE = (): LayoutRule[] => [leadParagraph(), wrapSections({ level: 2, breakOn: ['Takeaway'] })];
const BREAKING = (): LayoutRule[] => [leadParagraph(), wrapSections({ level: 2, breakOn: ['Takeaway', 'Note'] })];

function parsed(next: Random): { blocks: Block[]; limits: LayoutLimits } {
	const { source } = validDocument(next);
	const doc = parseMarkdown(source, 'f.md', between(next, 1, 30));
	return { blocks: doc.blocks, limits: { headingLevels: { min: 2, max: 3 }, imports: doc.script?.imports ?? [] } };
}

function flatten(nodes: readonly LayoutNode[]): LayoutNode[] {
	return nodes.flatMap((node) => (node.kind === 'group' ? flatten(node.children) : node.kind === 'lead' ? [node.block] : [node]));
}

/** Checks the shape the rules promise: one lead (at any depth) for the first paragraph, and each group opened by its `##` alone. */
function expectShape(blocks: readonly Block[], out: readonly LayoutNode[]): void {
	expect(flatten(out)).toEqual(blocks);
	const first = blocks.find((block) => block.kind === 'paragraph');
	const all = (nodes: readonly LayoutNode[]): LayoutNode[] =>
		nodes.flatMap((node) => (node.kind === 'group' ? [node, ...all(node.children)] : [node]));
	const leads = all(out).filter((node) => node.kind === 'lead');
	expect(leads.map((lead) => lead.block)).toEqual(first === undefined ? [] : [first]);
	for (const node of out) {
		if (node.kind === 'heading') expect(node.level).not.toBe(2);
		if (node.kind !== 'group') continue;
		const [head, ...rest] = node.children;
		expect(head).toMatchObject({ kind: 'heading', level: 2, line: node.line, column: node.column });
		expect(rest.some((child) => child.kind === 'heading' && child.level === 2)).toBe(false);
	}
}

describe('layout fuzz: the website rules keep every block, in order', () => {
	for (const seed of fuzzSeeds()) {
		it(`seed ${seed}`, () => {
			runSeeded(seed, fuzzIterations(), (next) => {
				const { blocks, limits } = parsed(next);
				expectShape(blocks, applyLayout(blocks, WEBSITE(), 'f.md', limits));
				const broken = applyLayout(blocks, BREAKING(), 'f.md', limits);
				expectShape(blocks, broken);
				for (const group of broken.filter((node) => node.kind === 'group')) {
					expect(group.children.some((child) => child.kind === 'component' && child.name === 'Note')).toBe(false);
				}
			});
		});
	}
});

/** A group whose `element` reads `script onload` first and `section` after, so only the first read is unsafe. */
function flipping(at: Pos, node: LayoutNode): unknown {
	let reads = 0;
	return {
		kind: 'group',
		get element() {
			reads++;
			return reads === 1 ? 'script onload' : 'section';
		},
		children: [node],
		...at
	};
}

/** The replaced node inside a chain of 20 groups that each hold the next one twice: over a million visits. */
function doubling(at: Pos, node: LayoutNode): unknown {
	let current: unknown = node;
	for (let k = 0; k < 20; k++) current = { kind: 'group', element: 'div', children: [current, current], ...at };
	return current;
}

/** A group holding the replaced node and then itself. */
function cyclic(at: Pos, node: LayoutNode): unknown {
	const group = { kind: 'group', element: 'section', children: [node] as unknown[], ...at };
	group.children.push(group);
	return group;
}

/**
 * One corruption per review-focus case. `node` builds a bad node from the one it replaces (and is reported at that
 * node's position); `whole` replaces the rule's entire output (reported at line 1, column 1).
 */
type Corruption =
	| { name: string; node: (at: Pos, replaced: LayoutNode) => unknown; at: 'node' | 'start' }
	| { name: string; whole: (nodes: LayoutNode[]) => unknown };

const CORRUPTIONS: readonly Corruption[] = [
	{ name: 'unknown kind', node: (at) => ({ kind: 'table', ...at }), at: 'node' },
	{ name: 'group with null children', node: (at) => ({ kind: 'group', element: 'section', children: null, ...at }), at: 'node' },
	{ name: 'element with an attribute', node: (at, n) => ({ kind: 'group', element: 'section onclick', children: [n], ...at }), at: 'node' },
	{ name: 'script element', node: (at, n) => ({ kind: 'group', element: 'script', children: [n], ...at }), at: 'node' },
	{ name: 'heading level 9', node: (at) => ({ kind: 'heading', level: 9, children: [], ...at }), at: 'node' },
	{ name: 'code block language with a quote', node: (at) => ({ kind: 'codeBlock', lang: 'x" onload', value: '', ...at }), at: 'node' },
	{
		name: 'component name with an attribute',
		node: (at) => ({ kind: 'component', name: 'A onload', props: new Map(), children: null, ...at }),
		at: 'node'
	},
	{
		name: 'prop name with an expression',
		node: (at) => ({ kind: 'component', name: 'Note', props: new Map([['x={1} y', { kind: 'boolean', value: true, ...at }]]), children: null, ...at }),
		at: 'node'
	},
	{ name: 'node holding a function', node: (_, n) => ({ ...n, handler: () => 1 }), at: 'start' },
	{ name: 'getter that flips', node: flipping, at: 'node' },
	{ name: 'node containing itself', node: cyclic, at: 'node' },
	{ name: 'node shared past the node budget', node: doubling, at: 'start' },
	{ name: 'non-array return', whole: (nodes) => ({ nodes }) }
];

/** Every place a node can sit: the top level and inside each group, at any depth. */
function slots(nodes: LayoutNode[]): { list: LayoutNode[]; index: number }[] {
	return nodes.flatMap((node, index) => [{ list: nodes, index }, ...(node.kind === 'group' ? slots(node.children) : [])]);
}

function expectCaught(next: Random, entry: Corruption): void {
	const { blocks, limits } = parsed(next);
	let where: Pos = { line: 1, column: 1 };
	const corrupt: LayoutRule = (nodes) => {
		const copy = structuredClone(nodes) as LayoutNode[];
		if ('whole' in entry) return entry.whole(copy) as LayoutNode[];
		const { list, index } = pick(next, slots(copy));
		const replaced = list[index] as LayoutNode;
		if (entry.at === 'node') where = { line: replaced.line, column: replaced.column };
		list[index] = entry.node({ line: replaced.line, column: replaced.column }, replaced) as LayoutNode;
		return copy;
	};
	let error: unknown = null;
	try {
		applyLayout(blocks, [...WEBSITE(), corrupt], 'f.md', limits);
	} catch (caught) {
		error = caught;
	}
	expect(error, entry.name).toBeInstanceOf(MarkdownError);
	const { file, line, column, message } = error as MarkdownError;
	expect([file, line, column], entry.name).toEqual(['f.md', where.line, where.column]);
	expect(message.startsWith('layout rule 2: '), `${entry.name}: ${message}`).toBe(true);
}

describe('layout fuzz: a corrupted node is always caught', () => {
	for (const seed of fuzzSeeds()) {
		it(`seed ${seed}`, () => {
			runSeeded(seed, fuzzIterations(), (next) => expectCaught(next, pick(next, CORRUPTIONS)));
		});
	}

	it.each(CORRUPTIONS.map((entry) => [entry.name, entry] as const))('%s, in every seed', (_, entry) => {
		for (const seed of fuzzSeeds()) {
			const next = prng(seed);
			for (let k = int(next, 4) + 1; k > 0; k--) expectCaught(next, entry);
		}
	});
});
