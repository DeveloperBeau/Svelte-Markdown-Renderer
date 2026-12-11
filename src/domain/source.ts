/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MarkdownError } from '../entities/MarkdownError.js';
import type { MarkdownDocument, Pos } from '../entities/tree.js';

/** One source line (or the part of it a block owns) and the position of its first character. */
export type Line = { text: string; line: number; column: number };

/** State shared by the block, inline and component readers while one body is parsed. */
export type Context = {
	file: string;
	headingLevels: { min: number; max: number };
	step: () => void;
	text: string;
	starts: number[];
	firstLine: number;
	script: MarkdownDocument['script'];
	style: string | null;
	identifiers: { name: string; pos: Pos }[];
};

export const BLANK = /^[ \t]*$/;
export const SPACE = /\s/;

export function fail(ctx: Context, pos: Pos, message: string): never {
	throw new MarkdownError(ctx.file, pos.line, pos.column, message);
}

/** The index of the last start at or before `offset`, by binary search. */
export function locate(starts: number[], offset: number): number {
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
export function posAt(ctx: Context, offset: number): Pos {
	const row = locate(ctx.starts, offset);
	return { line: ctx.firstLine + row, column: offset - (ctx.starts[row] as number) + 1 };
}

/** The index of the first of two or more trailing spaces, or -1 when there are fewer than two. */
export function trailingSpaces(text: string): number {
	let end = text.length;
	while (text.charAt(end - 1) === ' ') end--;
	return text.length - end >= 2 ? end : -1;
}

/** Throws at the first of two or more trailing spaces: hard line breaks are not supported. */
export function noTrailingSpaces(ctx: Context, line: Line): void {
	const at = trailingSpaces(line.text);
	if (at !== -1) {
		fail(ctx, { line: line.line, column: line.column + at }, 'Expected no trailing spaces: hard line breaks are not supported.');
	}
}

/** `text.indexOf(needle, from)`, with one step per character the search passes. */
export function scanTo(ctx: Context, needle: string, from: number): number {
	const found = ctx.text.indexOf(needle, from);
	const end = found === -1 ? ctx.text.length : found;
	for (let k = from; k < end; k++) ctx.step();
	return found;
}

/**
 * Checks the rest of the line after a closing tag at `offset`: only whitespace, and not two or more trailing
 * spaces. Returns the index of the next line.
 */
export function endOfLine(ctx: Context, offset: number, message: string): number {
	const pos = posAt(ctx, offset);
	const row = pos.line - ctx.firstLine;
	const rest = ctx.text.slice(offset, (ctx.starts[row + 1] ?? ctx.text.length + 1) - 1);
	const extra = rest.search(/[^ \t]/);
	if (extra !== -1) fail(ctx, { line: pos.line, column: pos.column + extra }, message);
	noTrailingSpaces(ctx, { text: rest, ...pos });
	return row + 1;
}
