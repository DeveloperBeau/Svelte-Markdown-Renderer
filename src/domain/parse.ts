/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MarkdownError } from '../entities/MarkdownError.js';
import type { Block, Inline, MarkdownDocument, Pos, PropValue } from '../entities/tree.js';
import { parseScript, scriptParts } from './script.js';

/** Parser options. `headingLevels` is the inclusive range of `#` counts a heading may use. */
export type ParseOptions = { headingLevels: { min: number; max: number } };

const DEFAULT_OPTIONS: ParseOptions = { headingLevels: { min: 2, max: 3 } };
const MAX_DEPTH = 16;

const BLANK = /^[ \t]*$/;
const HEADING = /^#+(?: |$)/;
const RULE = /^---[ \t]*$/;
const LIST = /^(?:-|\d{1,9}\.) /;
const NESTED = /^[ \t]+(?:-|\d{1,9}\.) /;
const SETEXT = /^(?:=+|-+)[ \t]*$/;
const LANG = /^[\w+#.-]+$/;
const SCRIPT = /^<script(?:[\s>]|$)/;
const STYLE = /^<style(?:[\s>]|$)/;
const COMPONENT_START = /^<[A-Z]/;
const COMPONENT = /^[A-Z][A-Za-z0-9_]*$/;
const PROP = /^[A-Za-z_$][\w$]*$/;
const RESERVED_PROPS = new Set(['children', '__proto__', 'constructor', 'prototype']);
const URL_PROPS = new Set(['href', 'src']);
const INTEGER = /^-?\d+$/;
const DECIMAL = /^-?\d+\.\d+$/;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const AUTOLINK = /<[A-Za-z][A-Za-z0-9+.-]*:/y;
const UPPER = /[A-Z]/;
const LETTER = /[A-Za-z]/;
const SPACE = /\s/;
const VISIBLE = /\S/;
const ESCAPABLE = new Set(['*', '_', '`', '[', ']', '\\', '<']);

type Line = { text: string; line: number; column: number };
type Kind = 'heading' | 'fence' | 'rule' | 'quote' | 'list' | 'table' | 'script' | 'style' | 'component';
type Frame = { kind: 'strong' | 'em' | 'link'; offset: number; children: Inline[] };
type Context = {
	file: string;
	options: ParseOptions;
	step: () => void;
	text: string;
	starts: number[];
	firstLine: number;
	script: MarkdownDocument['script'];
	style: string | null;
	identifiers: { name: string; pos: Pos }[];
};

function fail(ctx: Context, pos: Pos, message: string): never {
	throw new MarkdownError(ctx.file, pos.line, pos.column, message);
}

/** The index of the last start at or before `offset`, by binary search. */
function locate(starts: number[], offset: number): number {
	let low = 0;
	// Stryker disable next-line ArithmeticOperator: equivalent; a start past the end is undefined, which compares false.
	let high = starts.length - 1;
	while (low < high) {
		const mid = (low + high + 1) >> 1;
		if ((starts[mid] as number) <= offset) low = mid;
		else high = mid - 1;
	}
	return low;
}

/** The position of an offset in the normalised body. */
function posAt(ctx: Context, offset: number): Pos {
	const row = locate(ctx.starts, offset);
	return { line: ctx.firstLine + row, column: offset - (ctx.starts[row] as number) + 1 };
}

function blockStart(text: string): Kind | null {
	if (HEADING.test(text)) return 'heading';
	if (text.startsWith('```')) return 'fence';
	if (RULE.test(text)) return 'rule';
	if (text.startsWith('>')) return 'quote';
	if (LIST.test(text)) return 'list';
	if (text.startsWith('|')) return 'table';
	if (SCRIPT.test(text)) return 'script';
	if (STYLE.test(text)) return 'style';
	return COMPONENT_START.test(text) ? 'component' : null;
}

/** Drops one trailing space; two or more are a hard break, which is not supported. */
function cleanLine(ctx: Context, line: Line): Line {
	const { text } = line;
	let end = text.length;
	while (text.charAt(end - 1) === ' ') end--;
	if (text.length - end >= 2) {
		fail(ctx, { line: line.line, column: line.column + end }, 'Expected no trailing spaces: hard line breaks are not supported.');
	}
	return { ...line, text: text.slice(0, end) };
}

function hasText(children: Inline[]): boolean {
	return children.some((child) => {
		if (child.kind === 'text' || child.kind === 'code') return VISIBLE.test(child.value);
		if (child.kind === 'image') return VISIBLE.test(child.alt);
		return hasText((child as { children: Inline[] }).children);
	});
}

/** Parses inline Markdown over lines joined with "\n", in one left-to-right pass with a delimiter stack. */
function parseInline(ctx: Context, lines: Line[]): Inline[] {
	const segments = lines.map((line) => cleanLine(ctx, line));
	const src = segments.map((segment) => segment.text).join('\n');
	const starts: number[] = [];
	let total = 0;
	for (const segment of segments) {
		starts.push(total);
		total += segment.text.length + 1;
	}
	const pos = (offset: number): Pos => {
		const k = locate(starts, offset);
		const segment = segments[k] as Line;
		return { line: segment.line, column: segment.column + offset - (starts[k] as number) };
	};
	const failAt = (offset: number, message: string): never => fail(ctx, pos(offset), message);
	const unclosed = (frame: Frame): never =>
		failAt(
			frame.offset,
			frame.kind === 'link'
				? 'Expected a closing "]" for this "[".'
				: `Expected a closing "${frame.kind === 'strong' ? '**' : '*'}".`
		);

	const root: Inline[] = [];
	const stack: Frame[] = [];
	const open = { strong: 0, em: 0, link: 0 };
	let out = root;
	let buffer = '';
	let i = 0;
	const take = (count: number) => {
		for (let k = 0; k < count; k++) ctx.step();
		i += count;
	};
	const flush = () => {
		if (buffer !== '') out.push({ kind: 'text', value: buffer });
		buffer = '';
	};
	const push = (node: Inline) => {
		flush();
		out.push(node);
	};
	const enter = (kind: Frame['kind'], offset: number) => {
		if (stack.length === MAX_DEPTH) failAt(offset, `Expected at most ${MAX_DEPTH} levels of nested inline formatting.`);
		flush();
		const frame: Frame = { kind, offset, children: [] };
		stack.push(frame);
		open[kind]++;
		out = frame.children;
	};
	const leave = (): Frame => {
		flush();
		const frame = stack.pop() as Frame;
		open[frame.kind]--;
		out = stack.length === 0 ? root : (stack.at(-1) as Frame).children;
		return frame;
	};
	/** Reads `(url)` starting at `from`; returns the URL and the offset of the closing ")". */
	const url = (start: number, from: number): [string, number] => {
		if (src.charAt(from) !== '(') failAt(start, 'Expected "(" after "]": reference links are not supported.');
		const close = src.indexOf(')', from);
		const href = src.slice(from + 1, close === -1 ? src.length : close);
		const space = href.search(SPACE);
		if (space !== -1) failAt(from + 1 + space, 'Expected no whitespace inside a URL.');
		if (close === -1) failAt(from, 'Expected a closing ")" for this URL.');
		if (href === '') failAt(from, 'Expected a URL inside "()".');
		return [href, close];
	};

	while (i < src.length) {
		const c = src.charAt(i);
		const next = src.charAt(i + 1);
		if (c === '\\') {
			if (ESCAPABLE.has(next)) {
				buffer += next;
				take(2);
			} else if (next === '\n' || next === '') {
				failAt(i, 'Expected no trailing backslash: hard line breaks are not supported.');
			} else {
				buffer += c;
				take(1);
			}
		} else if (c === '`') {
			let size = 1;
			while (src.charAt(i + size) === '`') size++;
			let k = i + size;
			for (;;) {
				const ch = src.charAt(k);
				if (ch === '' || ch === '\n') failAt(i, `Expected a closing ${'`'.repeat(size)} for this code span.`);
				if (ch !== '`') {
					k++;
					continue;
				}
				let run = 1;
				while (src.charAt(k + run) === '`') run++;
				if (run === size) break;
				k += run;
			}
			push({ kind: 'code', value: src.slice(i + size, k) });
			take(k + size - i);
		} else if (c === '*') {
			let rem = 1;
			while (src.charAt(i + rem) === '*') rem++;
			const canOpen = src.charAt(i + rem) !== '' && !SPACE.test(src.charAt(i + rem));
			const canClose = i > 0 && !SPACE.test(src.charAt(i - 1));
			while (rem > 0) {
				const top = stack.at(-1);
				const size = rem === 1 || (rem >= 3 && top?.kind === 'em') ? 1 : 2;
				const kind = size === 1 ? 'em' : 'strong';
				if (canClose && top?.kind === kind) {
					const frame = leave();
					push({ kind, children: frame.children });
					take(size);
					rem -= size;
				} else if (canOpen) {
					const opened = rem >= 2 ? 2 : 1;
					enter(opened === 2 ? 'strong' : 'em', i);
					take(opened);
					rem -= opened;
				} else if (canClose && open[kind] > 0) {
					unclosed(top as Frame);
				} else if (canClose) {
					failAt(i, `Expected an opening "${'*'.repeat(size)}" before this one.`);
				} else {
					failAt(i, 'Expected "*" to touch text: write "\\*" for a literal asterisk.');
				}
			}
		} else if (c === '[') {
			if (open.link > 0) failAt(i, 'Expected no link inside a link.');
			enter('link', i);
			take(1);
		} else if (c === ']' && open.link > 0) {
			const top = stack.at(-1) as Frame;
			if (top.kind !== 'link') unclosed(top);
			const frame = leave();
			const [href, end] = url(frame.offset, i + 1);
			if (!hasText(frame.children)) failAt(frame.offset, 'Expected link text: a link needs text a reader can hear.');
			push({ kind: 'link', href, children: frame.children, ...pos(frame.offset) });
			take(end + 1 - i);
		} else if (c === '!' && next === '[') {
			let k = i + 2;
			let alt = '';
			while (src.charAt(k) !== ']') {
				const ch = src.charAt(k);
				if (ch === '') failAt(i, 'Expected a closing "]" for this "[".');
				if (ch === '[') failAt(k, 'Expected no "[" inside image alt text: write "\\[" for a literal one.');
				if (ch === '\\' && ESCAPABLE.has(src.charAt(k + 1))) {
					alt += src.charAt(k + 1);
					k += 2;
				} else {
					alt += ch;
					k++;
				}
			}
			const [href, end] = url(i, k + 1);
			push({ kind: 'image', src: href, alt, ...pos(i) });
			take(end + 1 - i);
		} else if (c === '<') {
			if (src.startsWith('<svelte:', i)) failAt(i, 'Expected no svelte: tags.');
			AUTOLINK.lastIndex = i;
			if (AUTOLINK.test(src)) failAt(i, 'Expected [text](url): autolinks are not supported.');
			if (src.startsWith('<!--', i)) failAt(i, 'Expected no HTML comments.');
			if (UPPER.test(next)) failAt(i, 'Expected a component on its own line, not inside a paragraph.');
			if (LETTER.test(next) || (next === '/' && LETTER.test(src.charAt(i + 2)))) {
				failAt(i, 'Expected no raw HTML tags: write "\\<" for a literal "<".');
			}
			buffer += c;
			take(1);
		} else {
			buffer += c;
			take(1);
		}
	}
	if (stack.length > 0) unclosed(stack[0] as Frame);
	flush();
	return root;
}

/** Collects the lines of a paragraph or list item that continue after `first`. */
function continuation(ctx: Context, lines: Line[], from: number, inList: boolean): number {
	let i = from;
	while (i < lines.length) {
		const line = lines[i] as Line;
		if (BLANK.test(line.text)) break;
		if (SETEXT.test(line.text) && !LIST.test(line.text)) {
			fail(ctx, line, 'Expected an ATX heading ("## Title"): setext headings are not supported.');
		}
		if (blockStart(line.text) !== null) break;
		const nested = inList ? NESTED.exec(line.text) : null;
		if (nested !== null) {
			const indent = nested[0].length - nested[0].trimStart().length;
			fail(ctx, { line: line.line, column: line.column + indent }, 'Expected a flat list: nested lists are not supported.');
		}
		ctx.step();
		i++;
	}
	return i;
}

/** Reads the component tag that starts the top-level line at `index`; returns the block and the next line index. */
function component(ctx: Context, index: number): [Block, number] {
	const { text } = ctx;
	const start = ctx.starts[index] as number;
	const at = (offset: number) => posAt(ctx, offset);
	let o = start + 1;
	const char = () => text.charAt(o);
	const advance = () => {
		ctx.step();
		o++;
	};
	while (char() !== '' && !SPACE.test(char()) && char() !== '/' && char() !== '>') advance();
	const name = text.slice(start + 1, o);
	if (name.startsWith('Smr__')) fail(ctx, at(start + 1), 'Expected a component name not starting with the reserved "Smr__".');
	if (!COMPONENT.test(name)) {
		fail(ctx, at(start + 1), `Expected a component name matching ${COMPONENT.source}, but found "${name}".`);
	}
	const props = new Map<string, PropValue>();
	let children: Inline[] | null = null;
	for (;;) {
		while (SPACE.test(char())) advance();
		const c = char();
		if (c === '') fail(ctx, at(start), `Expected ">" or "/>" to end the <${name}> tag.`);
		if (c === '/') {
			if (text.charAt(o + 1) !== '>') fail(ctx, at(o), 'Expected ">" right after "/".');
			advance();
			advance();
			break;
		}
		if (c === '>') {
			advance();
			const close = text.indexOf(`</${name}>`, o);
			if (close === -1) fail(ctx, at(start), `Expected a closing </${name}>.`);
			children = componentChildren(ctx, o, close);
			o = close + name.length + 3;
			break;
		}
		if (c === '{') fail(ctx, at(o), 'Expected name="value" props: spread and shorthand props are not supported.');
		const nameStart = o;
		while (char() !== '' && !SPACE.test(char()) && char() !== '=' && char() !== '/' && char() !== '>') advance();
		const prop = text.slice(nameStart, o);
		const namePos = at(nameStart);
		if (prop.includes(':')) fail(ctx, namePos, `Expected a prop name without ":", but found "${prop}".`);
		if (RESERVED_PROPS.has(prop)) fail(ctx, namePos, `Expected a prop name other than the reserved "${prop}".`);
		if (!PROP.test(prop)) fail(ctx, namePos, `Expected a prop name matching ${PROP.source}, but found "${prop}".`);
		if (props.has(prop)) fail(ctx, namePos, `Expected each prop once, but "${prop}" is repeated.`);
		if (char() !== '=') {
			props.set(prop, { kind: 'boolean', value: true, ...namePos });
			continue;
		}
		const equals = o;
		advance();
		const valuePos = at(o);
		const quote = char();
		if (quote === '"' || quote === "'") {
			const end = text.indexOf(quote, o + 1);
			if (end === -1) fail(ctx, valuePos, `Expected a closing ${quote} for this value.`);
			props.set(prop, { kind: 'string', value: text.slice(o + 1, end), ...valuePos });
			while (o <= end) advance();
		} else if (quote === '{') {
			const end = text.indexOf('}', o);
			if (end === -1) fail(ctx, valuePos, 'Expected a closing "}".');
			const inner = text.slice(o + 1, end).trim();
			props.set(prop, expression(ctx, prop, inner, valuePos));
			while (o <= end) advance();
		} else {
			fail(ctx, at(equals), 'Expected a quoted string or "{" after "=".');
		}
	}
	while (text.charAt(o) === ' ' || text.charAt(o) === '\t') o++;
	if (text.charAt(o) !== '\n' && o < text.length) fail(ctx, at(o), 'Expected a component on its own line.');
	const pos = at(start);
	return [{ kind: 'component', name, props, children, ...pos }, at(o).line - ctx.firstLine + 1];
}

function expression(ctx: Context, prop: string, inner: string, pos: Pos): PropValue {
	if (INTEGER.test(inner) || DECIMAL.test(inner)) return { kind: 'number', value: Number(inner), ...pos };
	if (inner === 'true' || inner === 'false') return { kind: 'boolean', value: inner === 'true', ...pos };
	if (!IDENTIFIER.test(inner)) {
		fail(ctx, pos, 'Expected a string, number, true, false or an imported name inside "{}".');
	}
	if (URL_PROPS.has(prop)) {
		fail(ctx, pos, `Expected a string for "${prop}": a URL prop can not be checked when it is an identifier.`);
	}
	ctx.identifiers.push({ name: inner, pos });
	return { kind: 'identifier', name: inner, ...pos };
}

/** The inline children between a component's open tag (ending before `from`) and its closing tag at `to`. */
function componentChildren(ctx: Context, from: number, to: number): Inline[] {
	const first = posAt(ctx, from);
	const lines = ctx.text
		.slice(from, to)
		.split('\n')
		.map((text, k): Line => ({ text, line: first.line + k, column: k === 0 ? first.column : 1 }));
	if ((lines[0] as Line).text === '') lines.shift();
	if (lines.length > 0 && BLANK.test((lines.at(-1) as Line).text)) lines.pop();
	const blank = lines.find((line) => BLANK.test(line.text));
	if (blank !== undefined) {
		fail(ctx, { line: blank.line, column: 1 }, 'Expected inline content: component children can not hold blank lines.');
	}
	return parseInline(ctx, lines);
}

/** Reads a top-level `<script>` or `<style>` element starting at line `index`; returns the next line index. */
function element(ctx: Context, index: number, tag: 'script' | 'style'): number {
	const start = ctx.starts[index] as number;
	const pos = posAt(ctx, start);
	if ((tag === 'script' ? ctx.script : ctx.style) !== null) fail(ctx, pos, `Expected at most one <${tag}>.`);
	const closing = `</${tag}>`;
	const close = ctx.text.indexOf(closing, start);
	if (close === -1) fail(ctx, pos, `Expected a closing ${closing}.`);
	const end = close + closing.length;
	const elementText = ctx.text.slice(start, end);
	if (tag === 'script') {
		const imports = parseScript(elementText, ctx.file, pos.line);
		const { lang, content } = scriptParts(elementText, ctx.file, pos.line);
		ctx.script = { source: content, lang, imports };
	} else {
		let o = start + 6;
		while (SPACE.test(ctx.text.charAt(o))) o++;
		if (ctx.text.charAt(o) !== '>') fail(ctx, posAt(ctx, o), 'Expected no attributes on <style>.');
		ctx.style = ctx.text.slice(o + 1, close);
	}
	let o = end;
	while (ctx.text.charAt(o) === ' ' || ctx.text.charAt(o) === '\t') o++;
	if (ctx.text.charAt(o) !== '\n' && o < ctx.text.length) {
		fail(ctx, posAt(ctx, o), `Expected nothing after ${closing} on its line.`);
	}
	const last = posAt(ctx, end).line - ctx.firstLine;
	for (let k = index; k <= last; k++) ctx.step();
	return last + 1;
}

function heading(ctx: Context, line: Line): Block {
	const { text } = line;
	let level = 0;
	while (text.charAt(level) === '#') level++;
	const { min, max } = ctx.options.headingLevels;
	if (level < min || level > max) {
		fail(ctx, line, `Expected a heading level from ${min} to ${max}, but found level ${level}.`);
	}
	const content = text.slice(level + 1);
	if (BLANK.test(content)) fail(ctx, line, `Expected heading text after "${'#'.repeat(level)}".`);
	ctx.step();
	const children = parseInline(ctx, [{ text: content, line: line.line, column: line.column + level + 1 }]);
	return { kind: 'heading', level: level as 2, children, line: line.line, column: line.column };
}

function fence(ctx: Context, lines: Line[], index: number): [Block, number] {
	const line = lines[index] as Line;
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
		const text = (lines[k] as Line).text;
		let run = 0;
		while (text.charAt(run) === '`') run++;
		if (run >= size && BLANK.test(text.slice(run))) {
			const value = lines
				.slice(index + 1, k)
				.map((row) => row.text)
				.join('\n');
			return [{ kind: 'codeBlock', lang: info === '' ? null : info, value, line: line.line, column: line.column }, k + 1];
		}
	}
	return fail(ctx, line, `Expected a closing ${'`'.repeat(3)} fence.`);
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
		const content = line.text.slice(marker[0].length);
		if (BLANK.test(content)) fail(ctx, line, 'Expected text after the list marker.');
		ctx.step();
		const end = continuation(ctx, lines, i + 1, true);
		const itemLines = [{ text: content, line: line.line, column: line.column + marker[0].length }, ...lines.slice(i + 1, end)];
		items.push(parseInline(ctx, itemLines));
		i = end;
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
	return [{ kind: 'quote', children: scanBlocks(ctx, inner, true), line: first.line, column: first.column }, i];
}

/** The line scanner. `inQuote` allows paragraphs only, as block quotes hold nothing else. */
function scanBlocks(ctx: Context, lines: Line[], inQuote: boolean): Block[] {
	const blocks: Block[] = [];
	let i = 0;
	while (i < lines.length) {
		const line = lines[i] as Line;
		if (BLANK.test(line.text)) {
			ctx.step();
			i++;
			continue;
		}
		const kind = blockStart(line.text);
		if (inQuote && kind !== null) fail(ctx, line, 'Expected only paragraphs inside a block quote.');
		let block: Block | null = null;
		switch (kind) {
			case 'heading':
				block = heading(ctx, line);
				i++;
				break;
			case 'rule':
				ctx.step();
				block = { kind: 'rule', line: line.line, column: line.column };
				i++;
				break;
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

/**
 * The parser with a step hook, for tests that check the scan is linear: `onStep` runs once per line the block
 * scanner consumes and once per character the inline scanner or a component tag reader moves past.
 */
export function scanMarkdown(
	body: string,
	file: string,
	firstLine: number,
	options: ParseOptions,
	onStep: () => void
): MarkdownDocument {
	const text = body.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
	const rows = text.split('\n');
	const starts: number[] = [];
	let offset = 0;
	for (const row of rows) {
		starts.push(offset);
		offset += row.length + 1;
	}
	const ctx: Context = { file, options, step: onStep, text, starts, firstLine, script: null, style: null, identifiers: [] };
	const lines = rows.map((row, k): Line => ({ text: row, line: firstLine + k, column: 1 }));
	const blocks = scanBlocks(ctx, lines, false);
	for (const { name, pos } of ctx.identifiers) {
		if (ctx.script?.imports.some((binding) => binding.local === name) !== true) fail(ctx, pos, `Expected "${name}" to be imported in the <script>.`);
	}
	return { script: ctx.script, style: ctx.style, blocks };
}

/** Parses a Markdown body (the file after its frontmatter) into a typed tree, throwing `MarkdownError` on anything unsupported. */
export function parseMarkdown(
	body: string,
	file: string,
	firstLine: number,
	options: ParseOptions = DEFAULT_OPTIONS
): MarkdownDocument {
	return scanMarkdown(body, file, firstLine, options, () => {});
}
