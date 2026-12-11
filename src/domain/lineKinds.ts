/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What a line starts, when it starts a block. */
export type LineKind =
	| 'heading'
	| 'fence'
	| 'rule'
	| 'otherRule'
	| 'quote'
	| 'table'
	| 'list'
	| 'otherList'
	| 'script'
	| 'style'
	| 'component';

const HEADING = /^#+(?: |$)/;
const RULE = /^---[ \t]*$/;
const DELIMITER_ROW = /^[-:| \t]+$/;
export const LIST = /^(?:-|\d{1,9}\.) /;
const OTHER_LIST = /^(?:[+*]|\d{1,9}\)) /;
const LEADING = /^[ \t]+/;
const SCRIPT = /^<script(?:[\s>]|$)/;
const STYLE = /^<style(?:[\s>]|$)/;
const COMPONENT = /^<[A-Z]/;

/** A line of only `=` or only `-`, which would make the line above a setext heading. */
export const SETEXT = /^(?:=+|-+)[ \t]*$/;

/** A thematic break in standard Markdown: three or more of one of `-`, `*` or `_`, with any spaces or tabs between. */
function isThematicBreak(text: string): boolean {
	if (LEADING.test(text)) return false;
	let mark = '';
	let count = 0;
	for (const c of text) {
		if (c === ' ' || c === '\t') continue;
		if ((c !== '-' && c !== '*' && c !== '_') || (mark !== '' && c !== mark)) return false;
		mark = c;
		count++;
	}
	return count >= 3;
}

function isTable(text: string): boolean {
	return text.startsWith('|') || (DELIMITER_ROW.test(text) && text.includes('|') && text.includes('-'));
}

/** The kind of block a line starts, or null for paragraph text. Leading whitespace never starts a block. */
export function lineKind(text: string): LineKind | null {
	if (HEADING.test(text)) return 'heading';
	if (text.startsWith('```')) return 'fence';
	if (RULE.test(text)) return 'rule';
	if (isThematicBreak(text)) return 'otherRule';
	if (text.startsWith('>')) return 'quote';
	if (LIST.test(text)) return 'list';
	if (isTable(text)) return 'table';
	if (OTHER_LIST.test(text)) return 'otherList';
	if (SCRIPT.test(text)) return 'script';
	if (STYLE.test(text)) return 'style';
	return COMPONENT.test(text) ? 'component' : null;
}

/**
 * For a line that starts with spaces or tabs: the length of that indentation when the rest would start a block or
 * underline a setext heading, otherwise -1.
 */
export function indentedBlock(text: string): number {
	const indent = LEADING.exec(text)?.[0] ?? '';
	const rest = text.slice(indent.length);
	return indent !== '' && (lineKind(rest) !== null || SETEXT.test(rest)) ? indent.length : -1;
}
