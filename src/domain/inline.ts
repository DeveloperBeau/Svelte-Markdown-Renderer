/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Inline, Pos } from '../entities/tree.js';
import { fail, locate, SPACE, trailingSpaces, type Context, type Line } from './source.js';

const MAX_DEPTH = 16;
const AUTOLINK = /<[A-Za-z][A-Za-z0-9+.-]*:/y;
const UPPER = /[A-Z]/;
const LETTER = /[A-Za-z]/;
const VISIBLE = /\S/;
const ESCAPABLE = new Set(['*', '_', '`', '[', ']', '\\', '<', '#']);

type Frame = { kind: 'strong' | 'em' | 'link'; offset: number; children: Inline[] };

/** Drops one trailing space; two or more are a hard break, which is not supported. */
function cleanLine(ctx: Context, line: Line): Line {
	const at = trailingSpaces(line.text);
	if (at !== -1) {
		fail(ctx, { line: line.line, column: line.column + at }, 'Expected no trailing spaces: hard line breaks are not supported.');
	}
	return { ...line, text: line.text.endsWith(' ') ? line.text.slice(0, -1) : line.text };
}

function hasText(children: Inline[]): boolean {
	return children.some((child) => {
		if (child.kind === 'text' || child.kind === 'code') return VISIBLE.test(child.value);
		if (child.kind === 'image') return VISIBLE.test(child.alt);
		return hasText(child.children);
	});
}

/** Parses inline Markdown over lines joined with "\n", in one left-to-right pass with a delimiter stack. */
export function parseInline(ctx: Context, lines: Line[]): Inline[] {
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
	/** Reads `(url)` starting at `from`, allowing balanced parentheses; returns the URL and the offset of its ")". */
	const url = (start: number, from: number): [string, number] => {
		if (src.charAt(from) !== '(') failAt(start, 'Expected "(" after "]": reference links are not supported.');
		const opens = [from];
		let k = from + 1;
		for (;;) {
			ctx.step();
			const ch = src.charAt(k);
			if (ch === '') failAt(opens.at(-1) as number, 'Expected a closing ")" for this "(".');
			if (SPACE.test(ch)) {
				if (!src.includes(')', k)) failAt(opens.at(-1) as number, 'Expected a closing ")" for this "(".');
				failAt(k, 'Expected no whitespace inside a URL.');
			}
			if (ch === '(') opens.push(k);
			if (ch === ')') opens.pop();
			if (opens.length === 0) break;
			k++;
		}
		if (k === from + 1) failAt(from, 'Expected a URL inside "()".');
		return [src.slice(from + 1, k), k];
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
				ctx.step();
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
				ctx.step();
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
