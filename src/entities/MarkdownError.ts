/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A Markdown compile error with a 1-based position in the named file. */
export class MarkdownError extends Error {
	readonly file: string;
	readonly line: number;
	readonly column: number;

	constructor(file: string, line: number, column: number, message: string) {
		super(message);
		this.name = 'MarkdownError';
		this.file = file;
		this.line = line;
		this.column = column;
	}
}
