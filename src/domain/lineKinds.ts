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
const OTHER_RULE = /^(?:-{4,}|\*{3,}|_{3,})[ \t]*$/;
const DELIMITER_ROW = /^[-:| \t]+$/;
export const LIST = /^(?:-|\d{1,9}\.) /;
const OTHER_LIST = /^[+*] /;
const SCRIPT = /^<script(?:[\s>]|$)/;
const STYLE = /^<style(?:[\s>]|$)/;
const COMPONENT = /^<[A-Z]/;

/** A line of only `=` or only `-`, which would make the line above a setext heading. */
export const SETEXT = /^(?:=+|-+)[ \t]*$/;

function isTable(text: string): boolean {
	return text.startsWith('|') || (DELIMITER_ROW.test(text) && text.includes('|') && text.includes('-'));
}

/** The kind of block a line starts, or null for paragraph text. Leading whitespace never starts a block. */
export function lineKind(text: string): LineKind | null {
	if (HEADING.test(text)) return 'heading';
	if (text.startsWith('```')) return 'fence';
	if (RULE.test(text)) return 'rule';
	if (OTHER_RULE.test(text)) return 'otherRule';
	if (text.startsWith('>')) return 'quote';
	if (isTable(text)) return 'table';
	if (LIST.test(text)) return 'list';
	if (OTHER_LIST.test(text)) return 'otherList';
	if (SCRIPT.test(text)) return 'script';
	if (STYLE.test(text)) return 'style';
	return COMPONENT.test(text) ? 'component' : null;
}
