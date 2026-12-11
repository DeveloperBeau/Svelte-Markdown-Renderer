/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { LayoutNode, LayoutRule } from '../entities/layout.js';
import { MarkdownError } from '../entities/MarkdownError.js';
import type { Block, Pos, ScriptImport } from '../entities/tree.js';
import { COMPONENT, PROP, RESERVED_PROPS } from './component.js';

/** What a layout's output is checked against: the heading range and the post's script imports. */
export type LayoutLimits = { headingLevels: { min: number; max: number }; imports: readonly ScriptImport[] };

type Paragraph = Block & { kind: 'paragraph' };

const ELEMENT = /^[a-z][a-z0-9-]*$/;
const UNSAFE_ELEMENTS = new Set(['script', 'style', 'textarea', 'title', 'iframe', 'object', 'embed']);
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
 * position. A group closes at the next heading of that level, or at a top-level component named in `breakOn`; that
 * component and what follows it stay at top level until the next heading of that level.
 */
export function wrapSections(options: { level: number; element?: string; breakOn?: readonly string[] }): LayoutRule {
	const { level, element = 'section', breakOn } = options;
	return (nodes) => {
		const out: LayoutNode[] = [];
		let group: LayoutNode[] | null = null;
		for (const node of nodes) {
			if (node.kind === 'heading' && node.level === level) {
				group = [node];
				out.push({ kind: 'group', element, children: group, line: node.line, column: node.column });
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

type Check = { file: string; rule: number; limits: LayoutLimits };
type Fields = Record<string, unknown>;

function fail(c: Check, pos: Pos, message: string): never {
	throw new MarkdownError(c.file, pos.line, pos.column, `layout rule ${c.rule}: ${message}`);
}

function record(c: Check, value: unknown, parent: Pos): Fields {
	if (typeof value !== 'object' || value === null) fail(c, parent, 'Expected a node object.');
	return value as Fields;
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

function inlines(c: Check, value: unknown, pos: Pos): void {
	for (const item of array(c, value, pos, 'inline content')) inline(c, item, pos);
}

function inline(c: Check, value: unknown, parent: Pos): void {
	const node = record(c, value, parent);
	switch (node.kind) {
		case 'text':
		case 'code':
			text(c, node.value, parent, `${node.kind} value`);
			return;
		case 'strong':
		case 'em':
			inlines(c, node.children, parent);
			return;
		case 'link': {
			const pos = located(c, node, parent);
			text(c, node.href, pos, 'link href');
			inlines(c, node.children, pos);
			return;
		}
		case 'image': {
			const pos = located(c, node, parent);
			text(c, node.src, pos, 'image src');
			text(c, node.alt, pos, 'image alt');
			return;
		}
		default:
			fail(c, parent, `Expected a known inline kind, but found ${JSON.stringify(node.kind)}.`);
	}
}

function propValue(c: Check, name: string, value: unknown, parent: Pos): void {
	const node = record(c, value, parent);
	const pos = located(c, node, parent);
	switch (node.kind) {
		case 'string':
			text(c, node.value, pos, `prop "${name}" value`);
			return;
		case 'number':
			if (!Number.isFinite(node.value)) fail(c, pos, `Expected a finite number for prop "${name}", but found ${String(node.value)}.`);
			return;
		case 'boolean':
			if (typeof node.value !== 'boolean') fail(c, pos, `Expected a boolean for prop "${name}".`);
			return;
		case 'identifier':
			if (!c.limits.imports.some((binding) => binding.local === node.name)) {
				fail(c, pos, `Expected "${String(node.name)}" to be imported in the <script>.`);
			}
			return;
		default:
			fail(c, pos, `Expected a known prop value kind, but found ${JSON.stringify(node.kind)}.`);
	}
}

function component(c: Check, node: Fields, pos: Pos): void {
	const name = text(c, node.name, pos, 'component name');
	if (name.startsWith('Smr__') || !COMPONENT.test(name)) {
		fail(c, pos, `Expected a component name matching ${COMPONENT} not starting with "Smr__", but found ${JSON.stringify(name)}.`);
	}
	if (!(node.props instanceof Map)) fail(c, pos, 'Expected component props to be a Map.');
	for (const [prop, value] of node.props as Map<unknown, unknown>) {
		if (typeof prop !== 'string' || RESERVED_PROPS.has(prop) || !PROP.test(prop)) {
			fail(
				c,
				pos,
				`Expected a prop name matching ${PROP} other than children, __proto__, constructor or prototype, but found ${JSON.stringify(prop)}.`
			);
		}
		propValue(c, prop, value, pos);
	}
	if (node.children !== null) inlines(c, node.children, pos);
}

function block(c: Check, value: unknown, parent: Pos): void {
	const node = record(c, value, parent);
	const pos = located(c, node, parent);
	switch (node.kind) {
		case 'heading': {
			const { min, max } = c.limits.headingLevels;
			const level = node.level;
			if (!Number.isInteger(level) || (level as number) < min || (level as number) > max) {
				fail(c, pos, `Expected a heading level from ${min} to ${max}, but found ${String(level)}.`);
			}
			inlines(c, node.children, pos);
			return;
		}
		case 'paragraph':
			inlines(c, node.children, pos);
			return;
		case 'list':
			if (typeof node.ordered !== 'boolean') fail(c, pos, 'Expected list ordered to be a boolean.');
			for (const item of array(c, node.items, pos, 'list items')) inlines(c, item, pos);
			return;
		case 'quote':
			for (const child of array(c, node.children, pos, 'quote children')) block(c, child, pos);
			return;
		case 'codeBlock':
			if (node.lang !== null && !LANG.test(text(c, node.lang, pos, 'code block lang'))) {
				fail(c, pos, `Expected a code block language matching ${LANG} or null, but found ${JSON.stringify(node.lang)}.`);
			}
			text(c, node.value, pos, 'code block value');
			return;
		case 'rule':
			return;
		case 'component':
			component(c, node, pos);
			return;
		default:
			fail(c, pos, `Expected a known block kind, but found ${JSON.stringify(node.kind)}.`);
	}
}

function layoutNode(c: Check, value: unknown, parent: Pos): void {
	const node = record(c, value, parent);
	if (node.kind === 'group') {
		const pos = located(c, node, parent);
		const element = text(c, node.element, pos, 'group element');
		if (!ELEMENT.test(element) || UNSAFE_ELEMENTS.has(element)) {
			fail(
				c,
				pos,
				`Expected a group element matching ${ELEMENT} other than script, style, textarea, title, iframe, object or embed, but found ${JSON.stringify(element)}.`
			);
		}
		for (const child of array(c, node.children, pos, 'group children')) layoutNode(c, child, pos);
	} else if (node.kind === 'lead') {
		const pos = located(c, node, parent);
		const inner = record(c, node.block, pos);
		if (inner.kind !== 'paragraph') fail(c, pos, 'Expected a lead to hold a paragraph.');
		block(c, inner, pos);
	} else {
		block(c, node, parent);
	}
}

/**
 * Runs `rules` in order. Each output is copied with `structuredClone` (so getters run once), the copy is checked
 * (known kinds, well-formed fields, safe element and names, headings within `limits.headingLevels`, identifier
 * props that name a script import, a position on every positioned node) and the copy goes to the next rule.
 * Throws a `MarkdownError` naming `file` and `layout rule <index>` on the first problem.
 */
export function applyLayout(
	nodes: LayoutNode[],
	rules: readonly LayoutRule[],
	file: string,
	limits: LayoutLimits
): LayoutNode[] {
	let current = nodes;
	rules.forEach((rule, index) => {
		const c: Check = { file, rule: index, limits };
		const output: unknown = rule(current);
		let copy: unknown;
		try {
			copy = structuredClone(output);
		} catch {
			fail(c, START, 'output is not cloneable');
		}
		if (!Array.isArray(copy)) fail(c, START, 'Expected the rule to return an array of nodes.');
		for (const node of copy) layoutNode(c, node, START);
		current = copy as LayoutNode[];
	});
	return current;
}
