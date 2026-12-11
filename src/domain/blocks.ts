/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Block, Inline } from '../entities/tree.js';
import { component } from './component.js';
import { parseInline } from './inline.js';
import { indentedBlock, LIST, lineKind, SETEXT } from './lineKinds.js';
import { parseScript, scriptParts } from './script.js';
import { BLANK, endOfLine, fail, noTrailingSpaces, posAt, scanTo, SPACE, type Context, type Line } from './source.js';

type Level = 1 | 2 | 3 | 4 | 5 | 6;

const LANG = /^[\w+#.-]+$/;
const INDENTED = /^ {4}/;
const TAB_IN_INDENT = /^[ \t]*\t/;
/** A list marker with nothing after it, which standard Markdown reads as an empty nested item. */
const BARE_MARKER = /^(?:[-+*]|\d{1,9}[.)])$/;
const TAB_MESSAGE = 'Expected no tab at the start of a block: tabs are not indentation.';

/** The checks for the start of a block: no indented code, no tab in the indentation, no indented block marker. */
function blockStartIndent(ctx: Context, line: Line): void {
	if (INDENTED.test(line.text)) fail(ctx, line, 'Expected no indented code: use a ``` fence.');
	if (TAB_IN_INDENT.test(line.text)) fail(ctx, line, TAB_MESSAGE);
	const indent = indentedBlock(line.text);
	if (indent !== -1) {
		fail(ctx, { line: line.line, column: line.column + indent }, 'Expected no indentation before a block marker.');
	}
}

/** Collects the lines that continue a paragraph or list item, starting at `from`; returns the index after them. */
function continuation(ctx: Context, lines: Line[], from: number, inList: boolean): number {
	let i = from;
	while (i < lines.length) {
		const line = lines[i] as Line;
		if (BLANK.test(line.text)) break;
		if (SETEXT.test(line.text) && !LIST.test(line.text)) {
			fail(ctx, line, 'Expected an ATX heading ("## Title"): setext headings are not supported.');
		}
		if (lineKind(line.text) !== null) break;
		const indent = indentedBlock(line.text);
		if (indent !== -1) {
			if (line.text.slice(0, indent).includes('\t')) fail(ctx, line, TAB_MESSAGE);
			const pos = { line: line.line, column: line.column + indent };
			if (indent >= 4) {
				fail(ctx, pos, 'Expected no block marker after four or more spaces: an indented block inside a paragraph or list item is not supported.');
			}
			if (inList && LIST.test(line.text.slice(indent))) fail(ctx, pos, 'Expected a flat list: nested lists are not supported.');
			fail(ctx, pos, 'Expected no indentation before a block marker.');
		}
		ctx.step();
		i++;
	}
	return i;
}

/** Reads a top-level `<script>` or `<style>` element starting at line `index`; returns the next line index. */
function element(ctx: Context, index: number, tag: 'script' | 'style'): number {
	const start = ctx.starts[index] as number;
	const pos = posAt(ctx, start);
	if ((tag === 'script' ? ctx.script : ctx.style) !== null) fail(ctx, pos, `Expected at most one <${tag}>.`);
	const closing = `</${tag}>`;
	const close = scanTo(ctx, closing, start);
	if (close === -1) fail(ctx, pos, `Expected a closing ${closing}.`);
	const end = close + closing.length;
	const elementText = ctx.text.slice(start, end);
	if (tag === 'script') {
		const parts = scriptParts(elementText, ctx.file, pos.line);
		const imports = parseScript(elementText, ctx.file, pos.line, parts);
		ctx.script = { source: parts.content, lang: parts.lang, imports };
	} else {
		let o = start + 6;
		while (SPACE.test(ctx.text.charAt(o))) o++;
		if (ctx.text.charAt(o) !== '>') fail(ctx, posAt(ctx, o), 'Expected no attributes on <style>.');
		ctx.style = ctx.text.slice(o + 1, close);
	}
	return endOfLine(ctx, end, `Expected nothing after ${closing} on its line.`);
}

function inRange(level: number, min: number, max: number): level is Level {
	return level >= min && level <= max;
}

function heading(ctx: Context, line: Line): Block {
	const { text } = line;
	let level = 0;
	while (text.charAt(level) === '#') level++;
	const { min, max } = ctx.headingLevels;
	if (!inRange(level, min, max)) {
		return fail(ctx, line, `Expected a heading level from ${min} to ${max}, but found level ${level}.`);
	}
	const content = text.slice(level + 1);
	if (BLANK.test(content)) fail(ctx, line, `Expected heading text after "${'#'.repeat(level)}".`);
	let end = content.length;
	while (content.charAt(end - 1) === ' ' || content.charAt(end - 1) === '\t') end--;
	let hashes = end;
	while (content.charAt(hashes - 1) === '#') hashes--;
	if (BLANK.test(content.charAt(hashes - 1))) {
		fail(ctx, { line: line.line, column: line.column + level + 1 + hashes }, 'Expected no closing "#" sequence on a heading.');
	}
	ctx.step();
	const children = parseInline(ctx, [{ text: content, line: line.line, column: line.column + level + 1 }]);
	return { kind: 'heading', level, children, line: line.line, column: line.column };
}

function fence(ctx: Context, lines: Line[], index: number): [Block, number] {
	const line = lines[index] as Line;
	noTrailingSpaces(ctx, line);
	let size = 0;
	while (line.text.charAt(size) === '`') size++;
	let end = line.text.length;
	while (line.text.charAt(end - 1) === ' ' || line.text.charAt(end - 1) === '\t') end--;
	const info = line.text.slice(size, end);
	if (info !== '' && !LANG.test(info)) {
		fail(ctx, { line: line.line, column: line.column + size }, 'Expected at most one language word after the fence.');
	}
	ctx.step();
	for (let k = index + 1; k < lines.length; k++) {
		ctx.step();
		const row = lines[k] as Line;
		let run = 0;
		while (row.text.charAt(run) === '`') run++;
		if (run >= size && BLANK.test(row.text.slice(run))) {
			noTrailingSpaces(ctx, row);
			const value = lines
				.slice(index + 1, k)
				.map((inner) => inner.text)
				.join('\n');
			return [{ kind: 'codeBlock', lang: info === '' ? null : info, value, line: line.line, column: line.column }, k + 1];
		}
	}
	return fail(ctx, line, 'Expected a closing ``` fence.');
}

function list(ctx: Context, lines: Line[], index: number): [Block, number] {
	const first = lines[index] as Line;
	const ordered = !first.text.startsWith('-');
	const items: Inline[][] = [];
	let i = index;
	while (i < lines.length) {
		const line = lines[i] as Line;
		const marker = LIST.exec(line.text);
		if (marker === null || marker[0].startsWith('-') === ordered) break;
		const number = Number.parseInt(marker[0], 10);
		if (ordered && number !== items.length + 1) {
			fail(ctx, line, `Expected list item number ${items.length + 1}, but found ${number}.`);
		}
		const content = line.text.slice(marker[0].length);
		if (BLANK.test(content)) fail(ctx, line, 'Expected text after the list marker.');
		const contentLine = { text: content, line: line.line, column: line.column + marker[0].length };
		blockStartIndent(ctx, contentLine);
		const inner = lineKind(content);
		if ((inner !== null && inner !== 'table') || BARE_MARKER.test(content)) {
			fail(ctx, contentLine, 'Expected text after the list marker, not another block marker.');
		}
		ctx.step();
		const end = continuation(ctx, lines, i + 1, true);
		const itemLines = [{ text: content, line: line.line, column: line.column + marker[0].length }, ...lines.slice(i + 1, end)];
		items.push(parseInline(ctx, itemLines));
		i = end;
	}
	let after = i;
	while (after < lines.length && BLANK.test((lines[after] as Line).text)) after++;
	if (after < lines.length) {
		const resumed = (lines[after] as Line).text;
		const marker = lineKind(resumed) === 'list' ? LIST.exec(resumed) : null;
		if (/^[ \t]/.test(resumed) || (marker !== null && marker[0].startsWith('-') !== ordered)) {
			fail(ctx, lines[i] as Line, 'Expected no blank line inside a list: it would split the list in two.');
		}
	}
	return [{ kind: 'list', ordered, items, line: first.line, column: first.column }, i];
}

function quote(ctx: Context, lines: Line[], index: number): [Block, number] {
	const first = lines[index] as Line;
	const inner: Line[] = [];
	let i = index;
	while (i < lines.length && (lines[i] as Line).text.startsWith('>')) {
		const line = lines[i] as Line;
		const cut = line.text.charAt(1) === ' ' ? 2 : 1;
		inner.push({ text: line.text.slice(cut), line: line.line, column: line.column + cut });
		i++;
	}
	if (i < lines.length && !BLANK.test((lines[i] as Line).text)) {
		fail(ctx, lines[i] as Line, 'Expected ">" at the start of this line, or a blank line to end the quote.');
	}
	return [{ kind: 'quote', children: scanBlocks(ctx, inner, true), line: first.line, column: first.column }, i];
}

/** The line scanner. `inQuote` allows paragraphs only, as block quotes hold nothing else. */
export function scanBlocks(ctx: Context, lines: Line[], inQuote: boolean): Block[] {
	const blocks: Block[] = [];
	let i = 0;
	while (i < lines.length) {
		const line = lines[i] as Line;
		if (BLANK.test(line.text)) {
			ctx.step();
			i++;
			continue;
		}
		blockStartIndent(ctx, line);
		const kind = lineKind(line.text);
		if (inQuote && kind !== null) fail(ctx, line, 'Expected only paragraphs inside a block quote.');
		let block: Block | null = null;
		switch (kind) {
			case 'heading':
				block = heading(ctx, line);
				i++;
				break;
			case 'rule':
				noTrailingSpaces(ctx, line);
				ctx.step();
				block = { kind: 'rule', line: line.line, column: line.column };
				i++;
				break;
			case 'otherRule':
				return fail(ctx, line, 'Expected exactly "---" for a horizontal rule.');
			case 'otherList':
				return fail(ctx, line, 'Expected "- " or "1. " to start a list item.');
			case 'table':
				return fail(ctx, line, 'Expected no tables: they are not supported.');
			case 'fence':
				[block, i] = fence(ctx, lines, i);
				break;
			case 'list':
				[block, i] = list(ctx, lines, i);
				break;
			case 'quote':
				[block, i] = quote(ctx, lines, i);
				break;
			case 'component':
				[block, i] = component(ctx, i);
				break;
			case 'script':
			case 'style':
				i = element(ctx, i, kind);
				break;
			default: {
				ctx.step();
				const end = continuation(ctx, lines, i + 1, false);
				block = { kind: 'paragraph', children: parseInline(ctx, lines.slice(i, end)), line: line.line, column: line.column };
				i = end;
			}
		}
		if (block !== null) blocks.push(block);
	}
	return blocks;
}
