/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { LayoutNode, LayoutRule } from '../entities/layout.js';
import { MarkdownError } from '../entities/MarkdownError.js';
import type { Block, Inline, Pos, PropValue, ScriptImport } from '../entities/tree.js';
import { COMPONENT, PROP, RESERVED_PROPS } from './component.js';

/** What a layout's output is checked against: the heading range and the post's script imports. */
export type LayoutLimits = { headingLevels: { min: number; max: number }; imports: readonly ScriptImport[] };

/**
 * The elements a group may render as: safe flow and sectioning elements that need no particular parent (so not
 * `figcaption` or `summary`, which Svelte flags outside `figure` and `details`). Reused for any tag target.
 */
export const GROUP_ELEMENTS: ReadonlySet<string> = new Set([
	'section',
	'article',
	'aside',
	'div',
	'header',
	'footer',
	'main',
	'nav',
	'figure',
	'details',
	'address',
	'hgroup',
	'search'
]);

/** The deepest nesting of nodes a rule output may hold, far below where copying or checking it would overflow. */
export const MAX_LAYOUT_DEPTH = 256;

/**
 * The most node visits one rule output may take to check, so a node shared by reference many times over can not
 * make checking and rebuilding grow without bound. A shared node counts once per use.
 */
export const MAX_LAYOUT_NODES = 100000;

type Paragraph = Block & { kind: 'paragraph' };

const LANG = /^[\w+#.-]+$/;
const START: Pos = { line: 1, column: 1 };

/** Turns the first top-level paragraph into a `lead` at the paragraph's position. Without a paragraph, nothing changes. */
export function leadParagraph(): LayoutRule {
	return (nodes) => {
		const index = nodes.findIndex((node) => node.kind === 'paragraph');
		return nodes.map((node, k) =>
			k === index ? { kind: 'lead', block: node as Paragraph, line: node.line, column: node.column } : node
		);
	};
}

/**
 * Wraps each heading of `level` and the nodes after it in a group (`element`, default `section`) at the heading's
 * position. A group closes at the next heading of `level` or shallower (a lower number), or at a top-level component
 * named in `breakOn`. A shallower heading or a breaking component, and what follows it, stays at top level until
 * the next heading of `level`.
 */
export function wrapSections(options: { level: number; element?: string; breakOn?: readonly string[] }): LayoutRule {
	const { level, element = 'section', breakOn } = options;
	return (nodes) => {
		const out: LayoutNode[] = [];
		let group: LayoutNode[] | null = null;
		for (const node of nodes) {
			if (node.kind === 'heading' && node.level <= level) {
				group = node.level === level ? [node] : null;
				out.push(group === null ? node : { kind: 'group', element, children: group, line: node.line, column: node.column });
			} else if (node.kind === 'component' && breakOn?.includes(node.name) === true) {
				group = null;
				out.push(node);
			} else if (group === null) {
				out.push(node);
			} else {
				group.push(node);
			}
		}
		return out;
	};
}

/** The rule being checked, the nodes on the path from the top of its output to the node being checked, and the visits so far. */
type Check = { file: string; rule: number; limits: LayoutLimits; path: Set<object>; visits: number };
type Fields = Record<string, unknown>;

function fail(c: Check, pos: Pos, message: string): never {
	throw new MarkdownError(c.file, pos.line, pos.column, `layout rule ${c.rule}: ${message}`);
}

/** Runs `check` on `value` as a node object, failing past `MAX_LAYOUT_NODES` visits, on a cycle or past `MAX_LAYOUT_DEPTH`. */
function enter<T>(c: Check, value: unknown, parent: Pos, check: (node: Fields) => T): T {
	if (typeof value !== 'object' || value === null) fail(c, parent, 'Expected a node object.');
	c.visits++;
	if (c.visits > MAX_LAYOUT_NODES) fail(c, START, `Expected at most ${MAX_LAYOUT_NODES} nodes.`);
	if (c.path.has(value)) fail(c, parent, 'Expected a tree, but a node contains itself.');
	if (c.path.size >= MAX_LAYOUT_DEPTH) fail(c, parent, `Expected nodes nested at most ${MAX_LAYOUT_DEPTH} deep.`);
	c.path.add(value);
	const result = check(value as Fields);
	c.path.delete(value);
	return result;
}

function whole(value: unknown): boolean {
	return Number.isInteger(value) && (value as number) >= 1;
}

/** The node's own position; fails at `parent` unless line and column are whole numbers from 1. */
function located(c: Check, node: Fields, parent: Pos): Pos {
	const { line, column } = node;
	if (!whole(line) || !whole(column)) {
		fail(c, parent, `Expected a "${String(node.kind)}" node to carry a numeric line and column.`);
	}
	return { line: line as number, column: column as number };
}

function array(c: Check, value: unknown, pos: Pos, what: string): unknown[] {
	if (!Array.isArray(value)) fail(c, pos, `Expected ${what} to be an array.`);
	return value;
}

function text(c: Check, value: unknown, pos: Pos, what: string): string {
	if (typeof value !== 'string') fail(c, pos, `Expected ${what} to be a string.`);
	return value;
}

/*
 * Each check returns a fresh node holding only its kind's known fields, so nothing else reaches the renderer.
 */

function inlines(c: Check, value: unknown, pos: Pos): Inline[] {
	return array(c, value, pos, 'inline content').map((item) => inline(c, item, pos));
}

function inline(c: Check, value: unknown, parent: Pos): Inline {
	return enter(c, value, parent, (node): Inline => {
		switch (node.kind) {
			case 'text':
			case 'code':
				return { kind: node.kind, value: text(c, node.value, parent, `${node.kind} value`) };
			case 'strong':
			case 'em':
				return { kind: node.kind, children: inlines(c, node.children, parent) };
			case 'link': {
				const pos = located(c, node, parent);
				const href = text(c, node.href, pos, 'link href');
				return { kind: 'link', href, children: inlines(c, node.children, pos), ...pos };
			}
			case 'image': {
				const pos = located(c, node, parent);
				const src = text(c, node.src, pos, 'image src');
				return { kind: 'image', src, alt: text(c, node.alt, pos, 'image alt'), ...pos };
			}
			default:
				fail(c, parent, `Expected a known inline kind, but found ${JSON.stringify(node.kind)}.`);
		}
	});
}

function propValue(c: Check, name: string, value: unknown, parent: Pos): PropValue {
	return enter(c, value, parent, (node): PropValue => {
		const pos = located(c, node, parent);
		switch (node.kind) {
			case 'string':
				return { kind: 'string', value: text(c, node.value, pos, `prop "${name}" value`), ...pos };
			case 'number':
				if (!Number.isFinite(node.value)) {
					fail(c, pos, `Expected a finite number for prop "${name}", but found ${String(node.value)}.`);
				}
				return { kind: 'number', value: node.value as number, ...pos };
			case 'boolean':
				if (typeof node.value !== 'boolean') fail(c, pos, `Expected a boolean for prop "${name}".`);
				return { kind: 'boolean', value: node.value, ...pos };
			case 'identifier':
				if (!c.limits.imports.some((binding) => binding.local === node.name)) {
					fail(c, pos, `Expected "${String(node.name)}" to be imported in the <script>.`);
				}
				return { kind: 'identifier', name: node.name as string, ...pos };
			default:
				fail(c, pos, `Expected a known prop value kind, but found ${JSON.stringify(node.kind)}.`);
		}
	});
}

function component(c: Check, node: Fields, pos: Pos): Block {
	const name = text(c, node.name, pos, 'component name');
	if (name.startsWith('Smr__') || !COMPONENT.test(name)) {
		fail(c, pos, `Expected a component name matching ${COMPONENT} not starting with "Smr__", but found ${JSON.stringify(name)}.`);
	}
	if (!(node.props instanceof Map)) fail(c, pos, 'Expected component props to be a Map.');
	const props = new Map<string, PropValue>();
	for (const [prop, value] of node.props as Map<unknown, unknown>) {
		if (typeof prop !== 'string' || RESERVED_PROPS.has(prop) || !PROP.test(prop)) {
			fail(
				c,
				pos,
				`Expected a prop name matching ${PROP} other than children, __proto__, constructor or prototype, but found ${JSON.stringify(prop)}.`
			);
		}
		props.set(prop, propValue(c, prop, value, pos));
	}
	const children = node.children === null ? null : inlines(c, node.children, pos);
	return { kind: 'component', name, props, children, ...pos };
}

function block(c: Check, value: unknown, parent: Pos): Block {
	return enter(c, value, parent, (node): Block => {
		const pos = located(c, node, parent);
		switch (node.kind) {
			case 'heading': {
				const { min, max } = c.limits.headingLevels;
				const level = node.level;
				if (!Number.isInteger(level) || (level as number) < min || (level as number) > max) {
					fail(c, pos, `Expected a heading level from ${min} to ${max}, but found ${String(level)}.`);
				}
				return { kind: 'heading', level: level as 1, children: inlines(c, node.children, pos), ...pos };
			}
			case 'paragraph':
				return { kind: 'paragraph', children: inlines(c, node.children, pos), ...pos };
			case 'list': {
				if (typeof node.ordered !== 'boolean') fail(c, pos, 'Expected list ordered to be a boolean.');
				const items = array(c, node.items, pos, 'list items').map((item) => inlines(c, item, pos));
				return { kind: 'list', ordered: node.ordered, items, ...pos };
			}
			case 'quote':
				return { kind: 'quote', children: array(c, node.children, pos, 'quote children').map((child) => block(c, child, pos)), ...pos };
			case 'codeBlock': {
				let lang: string | null = null;
				if (node.lang !== null) {
					lang = text(c, node.lang, pos, 'code block lang');
					if (!LANG.test(lang)) {
						fail(c, pos, `Expected a code block language matching ${LANG} or null, but found ${JSON.stringify(lang)}.`);
					}
				}
				return { kind: 'codeBlock', lang, value: text(c, node.value, pos, 'code block value'), ...pos };
			}
			case 'rule':
				return { kind: 'rule', ...pos };
			case 'component':
				return component(c, node, pos);
			default:
				fail(c, pos, `Expected a known block kind, but found ${JSON.stringify(node.kind)}.`);
		}
	});
}

function layoutNode(c: Check, value: unknown, parent: Pos): LayoutNode {
	const kind = typeof value === 'object' && value !== null ? (value as Fields).kind : null;
	if (kind === 'group') {
		return enter(c, value, parent, (node): LayoutNode => {
			const pos = located(c, node, parent);
			const element = text(c, node.element, pos, 'group element');
			if (!GROUP_ELEMENTS.has(element)) {
				fail(c, pos, `Expected a group element from ${[...GROUP_ELEMENTS].join(', ')}, but found ${JSON.stringify(element)}.`);
			}
			const children = array(c, node.children, pos, 'group children').map((child) => layoutNode(c, child, pos));
			return { kind: 'group', element, children, ...pos };
		});
	}
	if (kind === 'lead') {
		return enter(c, value, parent, (node): LayoutNode => {
			const pos = located(c, node, parent);
			const inner = block(c, node.block, pos);
			if (inner.kind !== 'paragraph') fail(c, pos, 'Expected a lead to hold a paragraph.');
			return { kind: 'lead', block: inner, ...pos };
		});
	}
	return block(c, value, parent);
}

/** A thrown value as text, or a fixed text when showing it throws too. */
function shown(error: unknown): string {
	try {
		return error instanceof Error ? error.message : String(error);
	} catch {
		return 'a value that could not be shown';
	}
}

/** Calls `rule`, turning anything it throws other than a `MarkdownError` into one naming the file and the rule. */
function call(c: Check, rule: LayoutRule, nodes: readonly LayoutNode[]): unknown {
	try {
		return rule(nodes);
	} catch (error) {
		if (error instanceof MarkdownError) throw error;
		const message = shown(error);
		return fail(c, START, `Expected the rule to return nodes, but it threw: ${message}`);
	}
}

/**
 * Runs `rules` in order. Each output is copied with `structuredClone` (so getters run once), the copy is checked
 * (known kinds, well-formed fields, a group element from `GROUP_ELEMENTS`, headings within
 * `limits.headingLevels`, identifier props that name a script import, a position on every positioned node, no
 * cycles, at most `MAX_LAYOUT_DEPTH` deep) and rebuilt from its known fields only, and that rebuilt tree goes to
 * the next rule. Throws a `MarkdownError` naming `file` and `layout rule <index>` on the first problem.
 *
 * Only rule outputs are checked. `nodes` itself is trusted as parser output and is returned unchecked when there
 * are no rules, so a hand-built tree must not be passed here expecting it to be checked.
 */
export function applyLayout(
	nodes: LayoutNode[],
	rules: readonly LayoutRule[],
	file: string,
	limits: LayoutLimits
): LayoutNode[] {
	let current = nodes;
	rules.forEach((rule, index) => {
		const c: Check = { file, rule: index, limits, path: new Set(), visits: 0 };
		const output = call(c, rule, current);
		let copy: unknown;
		try {
			copy = structuredClone(output);
		} catch {
			fail(c, START, 'output is too deep or not cloneable');
		}
		if (!Array.isArray(copy)) fail(c, START, 'Expected the rule to return an array of nodes.');
		current = copy.map((node) => layoutNode(c, node, START));
	});
	return current;
}
