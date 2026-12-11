/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MarkdownError } from '../entities/MarkdownError.js';
import type { MarkdownDocument } from '../entities/tree.js';
import { scanBlocks } from './blocks.js';
import { fail, type Context, type Line } from './source.js';

/** Parser options. `headingLevels` is the inclusive range of `#` counts a heading may use, within 1 to 6. */
export type ParseOptions = { headingLevels: { min: number; max: number } };

const DEFAULT_OPTIONS: ParseOptions = { headingLevels: { min: 2, max: 3 } };

function validLevel(level: number): boolean {
	return Number.isInteger(level) && level >= 1 && level <= 6;
}

/** Throws a `MarkdownError` for the file "<options>" unless min and max are whole numbers in 1..6 with min <= max. */
export function checkOptions({ headingLevels: { min, max } }: ParseOptions): void {
	if (!validLevel(min) || !validLevel(max) || min > max) {
		throw new MarkdownError(
			'<options>',
			1,
			1,
			`Expected headingLevels min and max to be whole numbers from 1 to 6 with min <= max, but found ${min} and ${max}.`
		);
	}
}

/**
 * The parser with a step hook, for tests that check the scan is linear: `onStep` runs once per line the block
 * scanner consumes and once per character an inline, tag, URL, code span or search loop moves past.
 */
export function scanMarkdown(
	body: string,
	file: string,
	firstLine: number,
	options: ParseOptions,
	onStep: () => void
): MarkdownDocument {
	checkOptions(options);
	const text = body.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
	const rows = text.split('\n');
	const starts: number[] = [];
	let offset = 0;
	for (const row of rows) {
		starts.push(offset);
		offset += row.length + 1;
	}
	const ctx: Context = {
		file,
		headingLevels: options.headingLevels,
		step: onStep,
		text,
		starts,
		firstLine,
		script: null,
		style: null,
		identifiers: []
	};
	const lines = rows.map((row, k): Line => ({ text: row, line: firstLine + k, column: 1 }));
	const blocks = scanBlocks(ctx, lines, false);
	for (const { name, pos } of ctx.identifiers) {
		if (ctx.script?.imports.some((binding) => binding.local === name) !== true) {
			fail(ctx, pos, `Expected "${name}" to be imported in the <script>.`);
		}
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
