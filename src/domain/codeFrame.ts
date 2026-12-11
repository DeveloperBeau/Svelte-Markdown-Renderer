/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The lines around a 1-based position in `source` for an error report: up to two lines before, the line itself,
 * and a caret under the column (tabs kept, so it lines up). CRLF and a BOM are read as the parser reads them.
 * Empty when the line is outside the source.
 */
export function codeFrame(source: string, line: number, column: number): string {
	const lines = source.replace(/^﻿/, '').replace(/\r\n/g, '\n').split('\n');
	if (line < 1 || line > lines.length) return '';
	const width = String(line).length;
	const rows: string[] = [];
	for (let n = Math.max(1, line - 2); n <= line; n++) rows.push(`${String(n).padStart(width)} | ${lines[n - 1] as string}`);
	const before = (lines[line - 1] as string).slice(0, column - 1).replace(/[^\t]/g, ' ');
	rows.push(`${' '.repeat(width)} | ${before}^`);
	return rows.join('\n');
}
