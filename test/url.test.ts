/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { MarkdownError } from '../src/entities/MarkdownError.js';
import { checkUrl, DEFAULT_SCHEMES, isSafeUrl, urlScheme } from '../src/domain/url.js';
import { UNSAFE_URLS } from './fuzz/injections.js';

const LINK = DEFAULT_SCHEMES.link;
const IMAGE = DEFAULT_SCHEMES.image;

describe('urlScheme', () => {
	it('lowercases the scheme before the first ":"', () => {
		expect(urlScheme('HTTPS://x.dev')).toBe('https');
		expect(urlScheme('mailto:a@b.c')).toBe('mailto');
	});

	it('strips leading and trailing C0 controls and spaces, and tab, CR and LF anywhere', () => {
		expect(urlScheme(' \x00\x1f https://x \x7f')).toBe('https');
		expect(urlScheme('ht\ttp\r\ns:x')).toBe('https');
		expect(urlScheme('\x20\x20')).toBeNull();
	});

	it('keeps other controls and spaces inside the scheme, so they never match an allowed one', () => {
		expect(urlScheme('java\x01script:x')).toBe('java\x01script');
		expect(urlScheme('java script:x')).toBe('java script');
		expect(urlScheme('a\x7fb:x')).toBe('a\x7fb');
	});

	it('finds no scheme when "/", "?" or "#" comes before any ":"', () => {
		for (const url of ['/x:y', './x:y', '../x', '#a:b', '?q:r', 'a/b:c', 'plain', '']) {
			expect(urlScheme(url), url).toBeNull();
		}
	});

	it('treats an empty scheme as a scheme', () => {
		expect(urlScheme(':x')).toBe('');
	});
});

describe('isSafeUrl (Review Focus 3)', () => {
	it.each(UNSAFE_URLS)('rejects %j for links and images', (url) => {
		expect(isSafeUrl(url, LINK)).toBe(false);
		expect(isSafeUrl(url, IMAGE)).toBe(false);
	});

	it('allows the default schemes and relative forms', () => {
		for (const url of ['https://x.dev', 'http://x.dev', 'HTTPS://X.DEV', '/x', './x', '../x', '#a', '?q', 'a/b', '']) {
			expect(isSafeUrl(url, LINK), url).toBe(true);
			expect(isSafeUrl(url, IMAGE), url).toBe(true);
		}
	});

	it('rejects a URL starting with "//" or holding a backslash, after normalising', () => {
		for (const url of ['\\\\evil.com', '//evil.com', '/\\evil.com', 'https:\\\\x', ' //x', '\t//x', '/\t/x', '\x01//x', 'a\\b', 'https://x/a\\b']) {
			expect(isSafeUrl(url, LINK), JSON.stringify(url)).toBe(false);
			expect(isSafeUrl(url, IMAGE), JSON.stringify(url)).toBe(false);
		}
		expect(isSafeUrl('/x//y', LINK)).toBe(true);
		expect(isSafeUrl('./x', LINK)).toBe(true);
		expect(isSafeUrl('https://x', LINK)).toBe(true);
	});

	it('allows mailto for links only', () => {
		expect(isSafeUrl('mailto:a@b.c', LINK)).toBe(true);
		expect(isSafeUrl('mailto:a@b.c', IMAGE)).toBe(false);
	});

	it('rejects an empty or unknown scheme', () => {
		expect(isSafeUrl(':x', LINK)).toBe(false);
		expect(isSafeUrl('ftp://x', LINK)).toBe(false);
		expect(isSafeUrl('https://x', [])).toBe(false);
	});

	it('uses the defaults the plan names', () => {
		expect(DEFAULT_SCHEMES).toEqual({ link: ['http', 'https', 'mailto'], image: ['http', 'https'] });
		expect(Object.isFrozen(DEFAULT_SCHEMES)).toBe(true);
		expect(Object.isFrozen(DEFAULT_SCHEMES.link)).toBe(true);
		expect(Object.isFrozen(DEFAULT_SCHEMES.image)).toBe(true);
	});
});

describe('checkUrl', () => {
	it('returns for a safe URL', () => {
		expect(() => checkUrl('https://x.dev', LINK, 'f.md', 3, 4)).not.toThrow();
	});

	it('throws a MarkdownError at the given position, naming the URL and the allowed schemes', () => {
		let error: unknown;
		try {
			checkUrl('javascript:x', LINK, 'f.md', 3, 4);
		} catch (caught) {
			error = caught;
		}
		expect(error).toBeInstanceOf(MarkdownError);
		expect(error).toMatchObject({
			file: 'f.md',
			line: 3,
			column: 4,
			message:
				'Expected a relative URL or one with the scheme http, https or mailto, with no "\\" and not starting with "//", but found "javascript:x".'
		});
	});

	it('words the message for one scheme and for none', () => {
		expect(() => checkUrl('x:y', ['https'], 'f.md', 1, 1)).toThrow(
			'Expected a relative URL or one with the scheme https, with no "\\" and not starting with "//", but found "x:y".'
		);
		expect(() => checkUrl('x:y', [], 'f.md', 1, 1)).toThrow('Expected a relative URL, with no "\\" and not starting with "//", but found "x:y".');
		expect(() => checkUrl('x:y', ['a', 'b'], 'f.md', 1, 1)).toThrow(
			'Expected a relative URL or one with the scheme a or b, with no "\\" and not starting with "//", but found "x:y".'
		);
	});
});
