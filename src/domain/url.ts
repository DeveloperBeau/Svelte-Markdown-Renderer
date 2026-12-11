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
 * `url` normalised the WHATWG way: leading C0 controls and spaces stripped, and tab, CR and LF removed everywhere.
 * (Trailing ones are stripped too by the WHATWG rules, but they always come after any scheme or leading "//", so
 * they can not change a check.)
 */
function normalise(url: string): string {
	let start = 0;
	// Past the end, charCodeAt gives NaN, which ends the loop.
	while (url.charCodeAt(start) <= 0x20) start++;
	return url.slice(start).replace(TAB_OR_NEWLINE, '');
}

/**
 * The lowercased scheme of `url` after normalising, or `null` for a relative URL. The scheme is whatever comes
 * before a ":" that precedes any "/", "?" or "#", so a scheme holding any other control or a space is kept as
 * written and never matches an allowed one.
 */
export function urlScheme(url: string): string | null {
	const normal = normalise(url);
	// With no match, search gives -1 and charAt(-1) gives "", so both cases fall through to null.
	const stop = normal.search(SCHEME_END);
	if (normal.charAt(stop) !== ':') return null;
	return normal.slice(0, stop).toLowerCase();
}

/**
 * True for a relative URL or one whose scheme is in `allowed` (lowercase names, without ":"). After normalising, a
 * URL starting with "//" (another host) or holding a backslash anywhere (which browsers read as "/") is never safe.
 */
export function isSafeUrl(url: string, allowed: readonly string[]): boolean {
	const normal = normalise(url);
	if (normal.startsWith('//') || normal.includes('\\')) return false;
	const scheme = urlScheme(normal);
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
		throw new MarkdownError(
			file,
			line,
			column,
			`Expected a relative URL${schemeList(allowed)}, with no "\\" and not starting with "//", but found ${JSON.stringify(url)}.`
		);
	}
}
