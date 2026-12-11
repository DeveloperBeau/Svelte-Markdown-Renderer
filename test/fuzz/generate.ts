/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Block } from '../../src/entities/tree.js';
import type { Injection } from './injections.js';
import { wrap } from './injections.js';
import { pick, type Random } from './prng.js';
import { between, int, oneIn, some } from './rng.js';

/** Inline content as the generator expects it to parse, without positions. */
export type ModelInline =
	| { kind: 'text'; value: string }
	| { kind: 'strong' | 'em'; children: ModelInline[] }
	| { kind: 'code'; value: string }
	| { kind: 'link'; href: string; children: ModelInline[] }
	| { kind: 'image'; src: string; alt: string };

export type ModelProp =
	| { kind: 'string'; value: string }
	| { kind: 'number'; value: number }
	| { kind: 'boolean'; value: boolean }
	| { kind: 'identifier'; name: string };

/** A block as the generator expects it to parse, without positions; props are `[name, value]` pairs in order. */
export type ModelBlock =
	| { kind: 'heading'; level: number; children: ModelInline[] }
	| { kind: 'paragraph'; children: ModelInline[] }
	| { kind: 'list'; ordered: boolean; items: ModelInline[][] }
	| { kind: 'quote'; children: ModelBlock[] }
	| { kind: 'codeBlock'; lang: string | null; value: string }
	| { kind: 'rule' }
	| { kind: 'component'; name: string; props: [string, ModelProp][]; children: ModelInline[] | null };

/** What a generated document must parse to: the exact blocks, and each block's oracle text (see `blockText`). */
export type Model = { blocks: ModelBlock[]; text: string[] };

type Piece = { src: string; nodes: ModelInline[] };
type Chunk = { src: string; block: ModelBlock | null };

const text = (value: string): ModelInline => ({ kind: 'text', value });
const plain = (value: string): Piece => ({ src: value, nodes: [text(value)] });

/** Words that look like code or markup but are plain text. None starts a block or touches a delimiter. */
const WORDS = ['alpha', 'Beta', 'x1', 'café', '☃', '{x}', '}', '&copy;', '1 < 2', 'a_b', 'a|b', '#tag', 'tab\there', '!'];
const ESCAPES: readonly Piece[] = ['*', '_', '`', '[', ']', '\\', '<', '#'].map((c) => ({ src: '\\' + c, nodes: [text(c)] }));
const CODES: readonly [string, string][] = [
	['`x`', 'x'],
	['`` a`b ``', ' a`b '],
	['`<div> *a* {y} \\`', '<div> *a* {y} \\'],
	['`\t[a](b)`', '\t[a](b)']
];
const ALTS: readonly [string, string][] = [
	['', ''],
	['logo *b*', 'logo *b*'],
	['x \\] y', 'x ] y']
];
/** URLs for images, links and `href` string props. */
export type UrlPool = { image: readonly string[]; link: readonly string[]; href: readonly string[] };
/** Which pool a document draws from: `render` URLs pass the renderer's default checks, `parse` ones need not. */
export type PoolName = 'render' | 'parse';

/** URLs the renderer accepts with its default schemes: images take no `mailto`, and no URL holds a backslash. */
const IMAGE_URLS = ['https://x.dev/a', '/p?q=1#h', './rel', 'x*y', 'https://en.wikipedia.org/wiki/A_(b)', 'f(a(b))'];
/**
 * URLs the parser must keep exactly as written but the renderer rejects: backslashes (escapes are not processed
 * in URLs), a leading "//", and schemes outside the defaults.
 */
const PARSE_ONLY_URLS = ['x\\*y', 'a\\b\\', '//cdn.x/a', 'javascript:void(0)', 'mailto:a@b.c'];
const NAMES = ['Note', 'Callout2', 'A_b'];
const PROPS = ['kind', 'level', 'open', 'href', 'value'];
const STRINGS = ['plain', '{x} }', '\\ &copy;', '</script>', "it's"];

/** The URL pools by name. */
export const URL_POOLS: Readonly<Record<PoolName, UrlPool>> = {
	render: {
		image: IMAGE_URLS,
		link: [...IMAGE_URLS, 'mailto:a@b.c'],
		href: STRINGS.filter((value) => !value.includes('\\'))
	},
	parse: {
		image: [...IMAGE_URLS, ...PARSE_ONLY_URLS],
		link: [...IMAGE_URLS, ...PARSE_ONLY_URLS],
		href: [...STRINGS, ...PARSE_ONLY_URLS]
	}
};

const NUMBERS: readonly [string, number][] = [
	['1', 1],
	['-2', -2],
	['3.25', 3.25]
];
const LOCALS = ['Icon', 'iconSize', 'data'];
const SCRIPT_BODY = [
	"import Icon from './Icon.svelte';",
	"import { size as iconSize } from '$lib/sizes';",
	"import * as data from '@scope/data/sub';"
];
const CODE_LINES = ['', '  *a* <div>', '\t{x}  ', '# not a heading', '- not a list', '</script>'];
/** Line breaks inside inline content, and the text each leaves in the tree (one trailing space is dropped). */
const BREAKS: readonly [string, string][] = [
	['\n', '\n'],
	[' \n', '\n'],
	['\n\t', '\n\t']
];

/** Joins adjacent text nodes, as the parser does. */
function merge(nodes: ModelInline[]): ModelInline[] {
	const out: ModelInline[] = [];
	for (const node of nodes) {
		const last = out.at(-1);
		if (node.kind === 'text' && last?.kind === 'text') last.value += node.value;
		else out.push({ ...node });
	}
	return out;
}

/** Pieces joined by separators, each given as `[source, text in the tree]`. */
function sequence(pieces: Piece[], separator: (k: number) => readonly [string, string]): Piece {
	let src = (pieces[0] as Piece).src;
	const nodes = [...(pieces[0] as Piece).nodes];
	for (let k = 1; k < pieces.length; k++) {
		const [between, value] = separator(k);
		src += between + (pieces[k] as Piece).src;
		nodes.push(text(value), ...(pieces[k] as Piece).nodes);
	}
	return { src, nodes: merge(nodes) };
}

const SPACE: readonly [string, string] = [' ', ' '];

/** A run of items separated by spaces that starts and ends with a word, so delimiters around it touch text. */
function run(next: Random, pool: UrlPool, depth: number, inLink: boolean): Piece {
	const first = plain(pick(next, WORDS));
	const middle = some(next, 0, 2, () => item(next, pool, depth, inLink));
	const last = middle.length > 0 ? [plain(pick(next, WORDS))] : [];
	return sequence([first, ...middle, ...last], () => SPACE);
}

function item(next: Random, pool: UrlPool, depth: number, inLink: boolean): Piece {
	const choice = int(next, depth >= 3 ? 3 : 7);
	if (choice === 0) return plain(pick(next, WORDS));
	if (choice === 1) return pick(next, ESCAPES);
	if (choice === 2) {
		const [src, value] = pick(next, CODES);
		return { src, nodes: [{ kind: 'code', value }] };
	}
	if (choice === 3) {
		const [alt, value] = pick(next, ALTS);
		const url = pick(next, pool.image);
		return { src: `![${alt}](${url})`, nodes: [{ kind: 'image', src: url, alt: value }] };
	}
	if (choice === 4 && !inLink) {
		const inner = run(next, pool, depth + 1, true);
		const url = pick(next, pool.link);
		return { src: `[${inner.src}](${url})`, nodes: [{ kind: 'link', href: url, children: inner.nodes }] };
	}
	const strong = choice === 5;
	const inner = run(next, pool, depth + 1, inLink);
	const delimiter = strong ? '**' : '*';
	return { src: delimiter + inner.src + delimiter, nodes: [{ kind: strong ? 'strong' : 'em', children: inner.nodes }] };
}

/** Inline content over `lines` lines. A line may end with one ignored space or the next may start with a tab. */
function inline(next: Random, pool: UrlPool, lines: number): Piece {
	const parts = some(next, lines, lines + 2, () => item(next, pool, 0, false));
	return sequence(parts, (k) => (k < lines ? pick(next, BREAKS) : SPACE));
}

function prop(next: Random, pool: UrlPool, name: string, locals: readonly string[]): [string, [string, ModelProp]] {
	const sort = int(next, locals.length > 0 && name !== 'href' ? 6 : 5);
	if (sort === 0) {
		const value = pick(next, name === 'href' ? pool.href : STRINGS);
		return [`="${value}"`, [name, { kind: 'string', value }]];
	}
	if (sort === 1) {
		const [src, value] = pick(next, NUMBERS);
		return [`={${src}}`, [name, { kind: 'number', value }]];
	}
	if (sort === 2) {
		const value = oneIn(next, 2);
		return [`={${value}}`, [name, { kind: 'boolean', value }]];
	}
	if (sort === 3) return ['', [name, { kind: 'boolean', value: true }]];
	if (sort === 4) return [`='"q"'`, [name, { kind: 'string', value: '"q"' }]];
	const local = pick(next, locals);
	return [`={${local}}`, [name, { kind: 'identifier', name: local }]];
}

function component(next: Random, pool: UrlPool, locals: readonly string[]): Chunk {
	const name = pick(next, NAMES);
	const names = [...new Set(some(next, 0, 3, () => pick(next, PROPS)))];
	const props = names.map((prop_) => prop(next, pool, prop_, locals));
	const open = `<${name}${props.map(([src], k) => pick(next, [' ', '\n\t']) + (names[k] as string) + src).join('')}`;
	const model = props.map(([, entry]) => entry);
	const shape = int(next, 3);
	if (shape === 0) return { src: `${open} />`, block: { kind: 'component', name, props: model, children: null } };
	const children = inline(next, pool, shape);
	const body = shape === 1 ? children.src : `\n${children.src}\n`;
	return { src: `${open}>${body}</${name}>`, block: { kind: 'component', name, props: model, children: children.nodes } };
}

type Kind = Block['kind'];

/** One maker per block kind; the document draws kinds from these keys. */
const MAKERS: Record<Kind, (next: Random, pool: UrlPool, locals: readonly string[]) => Chunk> = {
	heading(next, pool) {
		const level = between(next, 2, 3);
		const content = inline(next, pool, 1);
		return { src: `${'#'.repeat(level)} ${content.src}`, block: { kind: 'heading', level, children: content.nodes } };
	},
	paragraph(next, pool) {
		const content = inline(next, pool, between(next, 1, 3));
		return { src: content.src, block: { kind: 'paragraph', children: content.nodes } };
	},
	list(next, pool) {
		const ordered = oneIn(next, 2);
		const count = ordered && oneIn(next, 4) ? between(next, 10, 11) : between(next, 1, 3);
		const items = Array.from({ length: count }, () => inline(next, pool, between(next, 1, 2)));
		const src = items.map((entry, k) => (ordered ? `${k + 1}. ` : '- ') + entry.src).join('\n');
		return { src, block: { kind: 'list', ordered, items: items.map((entry) => entry.nodes) } };
	},
	quote(next, pool) {
		const paragraphs = some(next, 1, 2, () => inline(next, pool, between(next, 1, 2)));
		const prefix = () => pick(next, ['> ', '>']);
		const src = paragraphs.map((para) => para.src.split('\n').map((row) => prefix() + row).join('\n')).join('\n>\n');
		const children = paragraphs.map((para): ModelBlock => ({ kind: 'paragraph', children: para.nodes }));
		return { src, block: { kind: 'quote', children } };
	},
	codeBlock(next) {
		const value = some(next, 0, 3, () => pick(next, CODE_LINES)).join('\n');
		const lang = pick(next, ['', 'ts', 'c++']);
		const fence = pick(next, ['```', '````']);
		const body = value === '' && oneIn(next, 2) ? '' : `${value}\n`;
		return { src: `${fence}${lang}\n${body}${fence}`, block: { kind: 'codeBlock', lang: lang === '' ? null : lang, value } };
	},
	rule() {
		return { src: '---', block: { kind: 'rule' } };
	},
	component
};

const KINDS = Object.keys(MAKERS) as Kind[];
/** A blank line between two lists of one kind is rejected, so a list never follows a list. */
const AFTER_LIST = KINDS.filter((kind) => kind !== 'list');

function scriptChunk(next: Random): Chunk {
	const open = pick(next, ['<script>', '<script lang="ts">', "<script\n  lang='ts'\n>"]);
	return { src: `${open}\n${SCRIPT_BODY.join('\n')}\n</script>`, block: null };
}

/** A global rule, so the style never targets an element that a page may have mapped to a component. */
const STYLE: Chunk = { src: '<style>\n\t:global(p) { color: red; }\n</style>', block: null };

/**
 * The blocks of a document, plus a script and a style when `extras` is set, in a random order. A list never
 * follows a list, since a blank line between two lists of one kind is rejected.
 */
function chunks(next: Random, pool: UrlPool, extras: boolean): Chunk[] {
	const withScript = extras && oneIn(next, 2);
	const list: Chunk[] = [];
	let previous: Kind | null = null;
	for (let k = between(next, 1, 6); k > 0; k--) {
		const kind: Kind = pick(next, previous === 'list' ? AFTER_LIST : KINDS);
		list.push(MAKERS[kind](next, pool, withScript ? LOCALS : []));
		previous = kind;
	}
	const insert = (chunk: Chunk) => list.splice(int(next, list.length + 1), 0, chunk);
	if (withScript) insert(scriptChunk(next));
	if (extras && oneIn(next, 3)) insert(STYLE);
	return list;
}

/** Joins chunks with blank lines, which may hold spaces or tabs. Returns the source and each chunk's first line. */
function assemble(next: Random, list: Chunk[]): { source: string; lines: number[] } {
	let source = '';
	const lines: number[] = [];
	for (const chunk of list) {
		if (source !== '') source += pick(next, ['\n\n', '\n \t\n', '\n\n\n']);
		lines.push(source.split('\n').length);
		source += chunk.src;
	}
	return { source, lines };
}

/**
 * A random valid document and the blocks it must parse to. With the `render` pool (the default) every URL passes
 * the renderer's default checks; the `parse` pool adds URLs only the parser accepts.
 */
export function validDocument(next: Random, poolName: PoolName = 'render'): { source: string; model: Model } {
	const list = chunks(next, URL_POOLS[poolName], true);
	const blocks = list.flatMap((chunk) => (chunk.block === null ? [] : [chunk.block]));
	return { source: wrap(next, assemble(next, list).source).source, model: { blocks, text: blocks.map(blockText) } };
}

/** A valid document (without a script or style, with render-pool URLs) with one injected construct, and where parsing must fail. */
export function withInjection(next: Random, entry: Injection): { source: string; line: number; column: number } {
	const list = chunks(next, URL_POOLS.render, false);
	const index = entry.atEnd === true ? list.length : int(next, list.length + 1);
	list.splice(index, 0, { src: entry.source, block: null });
	const { source, lines } = assemble(next, list);
	return { source: wrap(next, source).source, line: (lines[index] as number) + entry.line, column: entry.column };
}

/** A parsed tree in model form: positions dropped and prop maps as `[name, value]` pairs. */
export function strip(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(strip);
	if (value instanceof Map) return [...value].map(strip);
	if (typeof value !== 'object' || value === null) return value;
	return Object.fromEntries(
		Object.entries(value)
			.filter(([key]) => key !== 'line' && key !== 'column')
			.map(([key, inner]) => [key, strip(inner)])
	);
}

/** Whitespace runs as one space, trimmed. */
export function collapse(value: string): string {
	return value.replace(/\s+/g, ' ').trim();
}

/** The text of inline content: text, code and image alt, in order. */
export function inlineText(nodes: readonly ModelInline[]): string {
	return nodes
		.map((node) => {
			if (node.kind === 'text' || node.kind === 'code') return node.value;
			if (node.kind === 'image') return node.alt;
			return inlineText(node.children);
		})
		.join('');
}

/** A block's text for the rendered-text oracle: code blocks exactly, everything else collapsed. */
export function blockText(block: Block | ModelBlock): string {
	switch (block.kind) {
		case 'codeBlock':
			return block.value;
		case 'heading':
		case 'paragraph':
			return collapse(inlineText(block.children));
		case 'list':
			return collapse(block.items.map(inlineText).join(' '));
		case 'quote':
			return collapse((block.children as (Block | ModelBlock)[]).map(blockText).join(' '));
		case 'component':
			return collapse(inlineText(block.children ?? []));
		default:
			return '';
	}
}
