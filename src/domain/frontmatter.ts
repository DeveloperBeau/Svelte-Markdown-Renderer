/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MarkdownError } from '../entities/MarkdownError.js';
import type { FrontmatterFields } from '../entities/options.js';

export type { FrontmatterFields };

const KEY = /^[A-Za-z_][\w-]*$/;
const QUOTED = /^(["'])((?:(?!\1)[^\\]|\\[\s\S])*)\1$/;
const FENCE = '---';

function unquote(value: string): string {
	const match = QUOTED.exec(value);
	return match === null ? value : (match[2] as string);
}

/** Splits leading `---` frontmatter from the body. Throws `MarkdownError` at the offending line. */
export function splitFrontmatter(
	source: string,
	file: string
): { fields: FrontmatterFields | null; body: string; bodyStartLine: number } {
	const text = source.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
	const lines = text.split('\n');
	if (lines[0] !== FENCE) return { fields: null, body: text, bodyStartLine: 1 };
	const close = lines.indexOf(FENCE, 1);
	if (close === -1) throw new MarkdownError(file, 1, 1, `Expected a closing "${FENCE}" line for the frontmatter.`);
	const fields = new Map<string, { value: string; line: number }>();
	for (let i = 1; i < close; i++) {
		const row = lines[i] as string;
		const line = i + 1;
		if (row.trim() === '') continue;
		const split = row.indexOf(': ');
		if (split === -1) throw new MarkdownError(file, line, 1, 'Expected "key: value" in the frontmatter.');
		const key = row.slice(0, split);
		if (!KEY.test(key)) {
			throw new MarkdownError(file, line, 1, `Expected a key matching ${KEY.source}, but found "${key}".`);
		}
		if (fields.has(key)) throw new MarkdownError(file, line, 1, `Expected each key once, but "${key}" is repeated.`);
		fields.set(key, { value: unquote(row.slice(split + 2).trim()), line });
	}
	return { fields, body: lines.slice(close + 1).join('\n'), bodyStartLine: close + 2 };
}
