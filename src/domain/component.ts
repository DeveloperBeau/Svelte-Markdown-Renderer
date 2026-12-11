/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Block, Inline, Pos, PropValue } from '../entities/tree.js';
import { parseInline } from './inline.js';
import { indentedBlock, lineKind, SETEXT } from './lineKinds.js';
import { BLANK, endOfLine, fail, noTrailingSpaces, posAt, scanTo, SPACE, type Context, type Line } from './source.js';

export const COMPONENT = /^[A-Z][A-Za-z0-9_]*$/;
export const PROP = /^[A-Za-z_$][\w$]*$/;
export const RESERVED_PROPS = new Set(['children', '__proto__', 'constructor', 'prototype']);
const URL_PROPS = new Set(['href', 'src']);
const INTEGER = /^-?\d+$/;
const DECIMAL = /^-?\d+\.\d+$/;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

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

/**
 * The inline children between a component's open tag (ending before `from`) and its closing tag at `to`. An empty
 * first line and a blank last line are dropped; blank lines and block syntax at the start of a line are rejected.
 */
function componentChildren(ctx: Context, from: number, to: number): Inline[] {
	const first = posAt(ctx, from);
	const lines = ctx.text
		.slice(from, to)
		.split('\n')
		.map((text, k): Line => ({ text, line: first.line + k, column: k === 0 ? first.column : 1 }));
	if ((lines[0] as Line).text === '') lines.shift();
	if (lines.length > 0 && BLANK.test((lines.at(-1) as Line).text)) lines.pop();
	for (const line of lines) {
		if (BLANK.test(line.text)) {
			fail(ctx, line, 'Expected inline content: component children can not hold blank lines.');
		}
		if (line.column === 1 && (lineKind(line.text) !== null || SETEXT.test(line.text) || indentedBlock(line.text) !== -1)) {
			fail(ctx, line, 'Expected inline content: component children can not hold block syntax.');
		}
	}
	return parseInline(ctx, lines);
}

/** Reads the component tag that starts the top-level line at `index`; returns the block and the next line index. */
export function component(ctx: Context, index: number): [Block, number] {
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
		while (SPACE.test(char())) {
			if (char() === '\n') {
				const row = at(o).line - ctx.firstLine;
				noTrailingSpaces(ctx, { text: text.slice(ctx.starts[row] as number, o), line: row + ctx.firstLine, column: 1 });
			}
			advance();
		}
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
			const close = scanTo(ctx, `</${name}>`, o);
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
			const end = scanTo(ctx, quote, o + 1);
			if (end === -1) fail(ctx, valuePos, `Expected a closing ${quote} for this value.`);
			props.set(prop, { kind: 'string', value: text.slice(o + 1, end), ...valuePos });
			o = end + 1;
		} else if (quote === '{') {
			const end = scanTo(ctx, '}', o);
			if (end === -1) fail(ctx, valuePos, 'Expected a closing "}".');
			props.set(prop, expression(ctx, prop, text.slice(o + 1, end).trim(), valuePos));
			o = end + 1;
		} else {
			fail(ctx, at(equals), 'Expected a quoted string or "{" after "=".');
		}
	}
	const pos = at(start);
	return [{ kind: 'component', name, props, children, ...pos }, endOfLine(ctx, o, 'Expected a component on its own line.')];
}
