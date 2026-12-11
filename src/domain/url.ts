/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MarkdownError } from '../entities/MarkdownError.js';

/** The schemes allowed when none are given: links may also use `mailto`. */
export const DEFAULT_SCHEMES: Readonly<{ link: readonly string[]; image: readonly string[] }> = Object.freeze({
	link: Object.freeze(['http', 'https', 'mailto']),
	image: Object.freeze(['http', 'https'])
});

/** The first character that ends a scheme, or shows there is none. */
const SCHEME_END = /[:/?#]/;
const TAB_OR_NEWLINE = /[\t\n\r]/g;

/**
 * The lowercased scheme of `url`, or `null` for a relative URL. Normalised the WHATWG way first: leading and
 * trailing C0 controls and spaces are stripped, and tab, CR and LF are removed everywhere. The scheme is whatever
 * comes before a ":" that precedes any "/", "?" or "#", so a scheme holding any other control or a space is kept
 * as written and never matches an allowed one.
 */
export function urlScheme(url: string): string | null {
	let start = 0;
	let end = url.length;
	while (start < end && url.charCodeAt(start) <= 0x20) start++;
	while (end > start && url.charCodeAt(end - 1) <= 0x20) end--;
	const normal = url.slice(start, end).replace(TAB_OR_NEWLINE, '');
	const stop = normal.search(SCHEME_END);
	if (stop === -1 || normal.charAt(stop) !== ':') return null;
	return normal.slice(0, stop).toLowerCase();
}

/** True for a relative URL or one whose scheme is in `allowed` (lowercase names, without ":"). */
export function isSafeUrl(url: string, allowed: readonly string[]): boolean {
	const scheme = urlScheme(url);
	return scheme === null || allowed.includes(scheme);
}

function schemeList(allowed: readonly string[]): string {
	if (allowed.length === 0) return '';
	const last = allowed.at(-1) as string;
	const rest = allowed.slice(0, -1);
	return ` or one with the scheme ${rest.length === 0 ? last : `${rest.join(', ')} or ${last}`}`;
}

/** Throws a `MarkdownError` at the given position unless `isSafeUrl(url, allowed)`. */
export function checkUrl(url: string, allowed: readonly string[], file: string, line: number, column: number): void {
	if (!isSafeUrl(url, allowed)) {
		throw new MarkdownError(file, line, column, `Expected a relative URL${schemeList(allowed)}, but found ${JSON.stringify(url)}.`);
	}
}
