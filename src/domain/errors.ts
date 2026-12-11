/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MarkdownError } from '../entities/MarkdownError.js';

/**
 * True for a `MarkdownError`, including one made by another loaded copy of the class: an object named
 * `MarkdownError` with a numeric line and column.
 */
export function isMarkdownError(error: unknown): error is MarkdownError {
	if (error instanceof MarkdownError) return true;
	if (typeof error !== 'object' || error === null) return false;
	const { name, line, column } = error as Record<string, unknown>;
	return name === 'MarkdownError' && typeof line === 'number' && typeof column === 'number';
}

/** A thrown value as text, or a fixed text when showing it throws too. */
export function shown(error: unknown): string {
	try {
		return error instanceof Error ? error.message : String(error);
	} catch {
		return 'a value that could not be shown';
	}
}
