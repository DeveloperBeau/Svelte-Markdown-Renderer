/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Block, Inline } from '../../src/entities/tree.js';
import type { Injection } from './injections.js';
import { wrap } from './injections.js';
import { pick, type Random } from './prng.js';
import { between, int, oneIn, some } from './rng.js';

/** What a generated document must parse to: each block's kind and its text (see `blockText`). */
export type Model = { blocks: { kind: Block['kind']; text: string }[]; text: string[] };

type Piece = { src: string; text: string };
type Chunk = { src: string; kind: Block['kind']; text: string } | { src: string; kind: null };

/** Words that look like code or markup but are plain text. None starts a block or touches a delimiter. */
const WORDS = ['alpha', 'Beta', 'x1', 'café', '☃', '{x}', '}', '&copy;', '1 < 2', 'a_b', 'a|b', '#tag', 'tab\there', '!'];
const ESCAPES: readonly Piece[] = ['*', '_', '`', '[', ']', '\\', '<'].map((c) => ({ src: '\\' + c, text: c }));
const CODES: readonly Piece[] = [
	{ src: '`x`', text: 'x' },
	{ src: '`` a`b ``', text: ' a`b ' },
	{ src: '`<div> *a* {y} \\`', text: '<div> *a* {y} \\' },
	{ src: '`\t[a](b)`', text: '\t[a](b)' }
];
const ALTS: readonly Piece[] = [
	{ src: '', text: '' },
	{ src: 'logo *b*', text: 'logo *b*' },
	{ src: 'x \\] y', text: 'x ] y' }
];
const URLS = ['https://x.dev/a', '/p?q=1#h', './rel', 'mailto:a@b.c', 'x\\*y'];
const NAMES = ['Note', 'Callout2', 'A_b'];
const PROPS = ['kind', 'level', 'open', 'href', 'value'];
const STRINGS = ['plain', '{x} }', '\\ &copy;', '</script>', "it's"];
const LOCALS = ['Icon', 'iconSize', 'data'];
const SCRIPT_BODY = [
	"import Icon from './Icon.svelte';",
	"import { size as iconSize } from '$lib/sizes';",
	"import * as data from '@scope/data/sub';"
];
const CODE_LINES = ['', '  *a* <div>', '\t{x}  ', '# not a heading', '- not a list', '</script>'];

/** The model text of pieces: each one's text, separated by spaces. */
const texts = (pieces: Piece[]): string => pieces.map((p) => p.text).join(' ');

const join = (pieces: Piece[]): Piece => ({ src: pieces.map((p) => p.src).join(' '), text: texts(pieces) });

const word = (next: Random): Piece => {
	const value = pick(next, WORDS);
	return { src: value, text: value };
};

/** A run of items separated by spaces that starts and ends with a word, so delimiters around it touch text. */
function run(next: Random, depth: number, inLink: boolean): Piece {
	const first = word(next);
	const middle = some(next, 0, 2, () => item(next, depth, inLink));
	return join([first, ...middle, ...(middle.length > 0 ? [word(next)] : [])]);
}

function item(next: Random, depth: number, inLink: boolean): Piece {
	const choice = int(next, depth >= 3 ? 3 : 7);
	if (choice === 0) return word(next);
	if (choice === 1) return pick(next, ESCAPES);
	if (choice === 2) return pick(next, CODES);
	if (choice === 3) {
		const alt = pick(next, ALTS);
		return { src: `![${alt.src}](${pick(next, URLS)})`, text: alt.text };
	}
	if (choice === 4 && !inLink) {
		const inner = run(next, depth + 1, true);
		return { src: `[${inner.src}](${pick(next, URLS)})`, text: inner.text };
	}
	const delimiter = choice === 5 ? '**' : '*';
	const inner = run(next, depth + 1, inLink);
	return { src: delimiter + inner.src + delimiter, text: inner.text };
}

/** Inline content over one or more lines. A line may end with one ignored space or the next may start with a tab. */
function inline(next: Random, lines: number): Piece {
	const parts = some(next, lines, lines + 2, () => item(next, 0, false));
	let src = (parts[0] as Piece).src;
	for (let k = 1; k < parts.length; k++) {
		const separator = k < lines ? pick(next, ['\n', ' \n', '\n\t']) : ' ';
		src += separator + (parts[k] as Piece).src;
	}
	return { src, text: texts(parts) };
}

function component(next: Random, locals: readonly string[]): Piece {
	const name = pick(next, NAMES);
	const names = [...new Set(some(next, 0, 3, () => pick(next, PROPS)))];
	const props = names.map((prop) => {
		const sort = int(next, locals.length > 0 && prop !== 'href' ? 5 : 4);
		const value =
			sort === 0
				? `="${pick(next, STRINGS)}"`
				: sort === 1
					? `={${pick(next, ['1', '-2', '3.25'])}}`
					: sort === 2
						? pick(next, ['={true}', '={false}', ''])
						: sort === 3
							? `='"q"'`
							: `={${pick(next, locals)}}`;
		return pick(next, [' ', '\n\t']) + prop + value;
	});
	const open = `<${name}${props.join('')}`;
	const shape = int(next, 3);
	if (shape === 0) return { src: `${open} />`, text: '' };
	const children = inline(next, shape);
	const body = shape === 1 ? children.src : `\n${children.src}\n`;
	return { src: `${open}>${body}</${name}>`, text: children.text };
}

function block(next: Random, locals: readonly string[]): Chunk {
	const kind = pick(next, ['heading', 'paragraph', 'list', 'quote', 'codeBlock', 'rule', 'component'] as const);
	if (kind === 'heading') {
		const text = inline(next, 1);
		return { src: `${'#'.repeat(between(next, 2, 3))} ${text.src}`, kind, text: text.text };
	}
	if (kind === 'paragraph') return { ...inline(next, between(next, 1, 3)), kind };
	if (kind === 'list') {
		const ordered = oneIn(next, 2);
		const items = some(next, 1, 3, () => inline(next, between(next, 1, 2)));
		const src = items.map((entry, k) => (ordered ? `${k + 1}. ` : '- ') + entry.src).join('\n');
		return { src, kind, text: texts(items) };
	}
	if (kind === 'quote') {
		const paragraphs = some(next, 1, 2, () => inline(next, between(next, 1, 2)));
		const prefix = () => pick(next, ['> ', '>']);
		const src = paragraphs.map((para) => para.src.split('\n').map((row) => prefix() + row).join('\n')).join('\n>\n');
		return { src, kind, text: texts(paragraphs) };
	}
	if (kind === 'codeBlock') {
		const value = some(next, 0, 3, () => pick(next, CODE_LINES)).join('\n');
		const lang = pick(next, ['', 'ts', 'c++']);
		const fence = pick(next, ['```', '````']);
		const body = value === '' && oneIn(next, 2) ? '' : `${value}\n`;
		return { src: `${fence}${lang}\n${body}${fence}`, kind, text: value };
	}
	if (kind === 'rule') return { src: '---', kind, text: '' };
	return { ...component(next, locals), kind };
}

function scriptChunk(next: Random): Chunk {
	const open = pick(next, ['<script>', '<script lang="ts">', "<script\n  lang='ts'\n>"]);
	return { src: `${open}\n${SCRIPT_BODY.join('\n')}\n</script>`, kind: null };
}

const STYLE: Chunk = { src: '<style>\n\tp { color: red; }\n</style>', kind: null };

/** The blocks of a document, plus a script and a style when `extras` is set, in a random order. */
function chunks(next: Random, extras: boolean): Chunk[] {
	const withScript = extras && oneIn(next, 2);
	const list = some(next, 1, 6, () => block(next, withScript ? LOCALS : []));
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

function modelOf(list: Chunk[]): Model {
	const blocks = list.flatMap((chunk) =>
		chunk.kind === null ? [] : [{ kind: chunk.kind, text: chunk.kind === 'codeBlock' ? chunk.text : collapse(chunk.text) }]
	);
	return { blocks, text: blocks.map((b) => b.text) };
}

/** A random valid document and the blocks it must parse to. */
export function validDocument(next: Random): { source: string; model: Model } {
	const list = chunks(next, true);
	return { source: wrap(next, assemble(next, list).source).source, model: modelOf(list) };
}

/** A valid document (without a script or style) with one injected construct, and where parsing must fail. */
export function withInjection(next: Random, entry: Injection): { source: string; line: number; column: number } {
	const list = chunks(next, false);
	const index = entry.atEnd === true ? list.length : int(next, list.length + 1);
	list.splice(index, 0, { src: entry.source, kind: null });
	const { source, lines } = assemble(next, list);
	return { source: wrap(next, source).source, line: (lines[index] as number) + entry.line, column: entry.column };
}

/** Whitespace runs as one space, trimmed. */
export function collapse(text: string): string {
	return text.replace(/\s+/g, ' ').trim();
}

/** The text of inline content: text, code and image alt, in order. */
export function inlineText(nodes: Inline[]): string {
	return nodes
		.map((node) => {
			if (node.kind === 'text' || node.kind === 'code') return node.value;
			if (node.kind === 'image') return node.alt;
			return inlineText(node.children);
		})
		.join('');
}

/** A block's text for the oracle: code blocks exactly, everything else collapsed. */
export function blockText(block: Block): string {
	switch (block.kind) {
		case 'codeBlock':
			return block.value;
		case 'heading':
		case 'paragraph':
			return collapse(inlineText(block.children));
		case 'list':
			return collapse(block.items.map(inlineText).join(' '));
		case 'quote':
			return collapse(block.children.map(blockText).join(' '));
		case 'component':
			return collapse(inlineText(block.children ?? []));
		default:
			return '';
	}
}
