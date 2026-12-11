/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import type { RenderOptions } from '../src/entities/elements.js';
import type { LayoutNode } from '../src/entities/layout.js';
import type { Inline } from '../src/entities/tree.js';
import { MarkdownError } from '../src/entities/MarkdownError.js';
import { DEFAULT_ELEMENTS } from '../src/domain/elements.js';
import { applyLayout, leadParagraph, wrapSections } from '../src/domain/layout.js';
import { parseMarkdown } from '../src/domain/parse.js';
import { renderSvelte } from '../src/domain/render.js';
import { DEFAULT_SCHEMES, isSafeUrl } from '../src/domain/url.js';
import { withInjection } from './fuzz/generate.js';
import { RENDER_INJECTIONS, type Injection } from './fuzz/injections.js';
import { fuzzIterations, fuzzSeeds, pick, prng, runSeeded, type Random } from './fuzz/prng.js';
import { between, int, oneIn, some } from './fuzz/rng.js';

const UNSAFE = ['javascript', 'vbscript', 'data', 'file', 'blob'];
const PAYLOADS = ['alert(1)', '//x.dev/a', 'text/html,<b>x</b>', ''];
/** Every C0 control (tab, CR and LF among them) and the space. */
const NOISE = [...Array.from({ length: 0x20 }, (_, code) => String.fromCharCode(code)), ' '];
const STRIPPED = ['\t', '\n', '\r'];
const SEGMENT = 'abcXYZ019._~-%';
const AT = { line: 4, column: 7 };
const COMPONENTS = new Map(['Note', 'Callout2', 'A_b'].map((name) => [name, { from: `./${name}.svelte` }]));
const OPTIONS: RenderOptions = { elements: DEFAULT_ELEMENTS, components: COMPONENTS, allowedSchemes: DEFAULT_SCHEMES, urlProps: ['href', 'src'], metadata: {} };

function randomCase(next: Random, value: string): string {
	return [...value].map((ch) => (oneIn(next, 2) ? ch.toUpperCase() : ch)).join('');
}

function insert(value: string, at: number, piece: string): string {
	return value.slice(0, at) + piece + value.slice(at);
}

/** An unsafe scheme in random case, with 1 to 3 controls or spaces put inside the scheme or at either end. */
function unsafeUrl(next: Random): string {
	let scheme = randomCase(next, pick(next, UNSAFE));
	let tail = `:${pick(next, PAYLOADS)}`;
	for (let k = between(next, 1, 3); k > 0; k--) {
		const noise = pick(next, NOISE);
		if (oneIn(next, 4)) tail += noise;
		else scheme = insert(scheme, int(next, scheme.length + 1), noise);
	}
	return scheme + tail;
}

/** One to four path characters, never empty, so a "/" start is never followed by another "/". */
function segment(next: Random): string {
	return some(next, 1, 4, () => pick(next, [...SEGMENT])).join('');
}

/** A relative URL: no ":" before the first "/", "?" or "#". */
function relativeUrl(next: Random): string {
	const start = pick(next, ['/', './', '../', '#', '?', '']);
	const rest = some(next, 0, 3, () => segment(next) + pick(next, ['/', '?', '#', ':', '='])).join('');
	return start === '' ? `${segment(next)}${pick(next, ['/', '?', '#'])}${rest}` : start + rest;
}

/** An allowed scheme in random case, with stripped noise at either end and tab, CR or LF anywhere. */
function allowedUrl(next: Random, schemes: readonly string[]): string {
	let url = `${randomCase(next, pick(next, schemes))}:${segment(next)}`;
	for (let k = between(next, 0, 2); k > 0; k--) url = insert(url, int(next, url.length + 1), pick(next, STRIPPED));
	const edge = () => some(next, 0, 2, () => pick(next, NOISE)).join('');
	return edge() + url + edge();
}

/** Tab, CR or LF put anywhere, and C0 controls or spaces in front: all removed by normalising. */
function noisy(next: Random, url: string): string {
	let out = url;
	for (let k = between(next, 0, 2); k > 0; k--) out = insert(out, int(next, out.length + 1), pick(next, STRIPPED));
	return some(next, 0, 2, () => pick(next, NOISE)).join('') + out;
}

/** A URL reaching another host: a leading "//", or a backslash anywhere in a relative or allowed URL. */
function offHostUrl(next: Random): string {
	if (oneIn(next, 2)) return noisy(next, `//${segment(next)}${pick(next, ['', '/a', '?q'])}`);
	const base = oneIn(next, 2) ? relativeUrl(next) : allowedUrl(next, DEFAULT_SCHEMES.link).trim();
	return noisy(next, insert(base, int(next, base.length + 1), '\\'));
}

/** The link, image, href prop and src prop that carry `url`, each as hand-built nodes at `AT`. */
function carriers(url: string): { what: string; nodes: LayoutNode[] }[] {
	const paragraph = (child: Inline): LayoutNode => ({ kind: 'paragraph', children: [child], line: 1, column: 1 });
	const prop = (name: string): LayoutNode => ({
		kind: 'component',
		name: 'Note',
		props: new Map([[name, { kind: 'string', value: url, ...AT }]]),
		children: null,
		line: 1,
		column: 1
	});
	return [
		{ what: 'link', nodes: [paragraph({ kind: 'link', href: url, children: [{ kind: 'text', value: 'a' }], ...AT })] },
		{ what: 'image', nodes: [paragraph({ kind: 'image', src: url, alt: 'a', ...AT })] },
		{ what: 'href prop', nodes: [prop('href')] },
		{ what: 'src prop', nodes: [prop('src')] }
	];
}

function render(nodes: LayoutNode[]): string {
	return renderSvelte({ script: null, style: null, blocks: [] }, nodes, OPTIONS, 'f.md');
}

describe('url fuzz: unsafe schemes are always rejected (false negative)', () => {
	for (const seed of fuzzSeeds()) {
		it(`seed ${seed}`, () => {
			runSeeded(seed, fuzzIterations(), (next) => {
				const url = unsafeUrl(next);
				expect(isSafeUrl(url, DEFAULT_SCHEMES.link), JSON.stringify(url)).toBe(false);
				expect(isSafeUrl(url, DEFAULT_SCHEMES.image), JSON.stringify(url)).toBe(false);
				for (const { what, nodes } of carriers(url)) {
					let error: unknown = null;
					try {
						render(nodes);
					} catch (caught) {
						error = caught;
					}
					expect(error, `${what} ${JSON.stringify(url)}`).toBeInstanceOf(MarkdownError);
					expect(error).toMatchObject({ file: 'f.md', ...AT });
				}
			});
		});
	}
});

describe('url fuzz: a leading "//" or any backslash is always rejected (false negative)', () => {
	for (const seed of fuzzSeeds()) {
		it(`seed ${seed}`, () => {
			runSeeded(seed, fuzzIterations(), (next) => {
				const url = offHostUrl(next);
				expect(isSafeUrl(url, DEFAULT_SCHEMES.link), JSON.stringify(url)).toBe(false);
				expect(isSafeUrl(url, DEFAULT_SCHEMES.image), JSON.stringify(url)).toBe(false);
				for (const { what, nodes } of carriers(url)) {
					expect(() => render(nodes), `${what} ${JSON.stringify(url)}`).toThrow(MarkdownError);
				}
			});
		});
	}
});

describe('url fuzz: relative and allowed URLs are accepted (false positive)', () => {
	for (const seed of fuzzSeeds()) {
		it(`seed ${seed}`, () => {
			runSeeded(seed, fuzzIterations(), (next) => {
				const relative = relativeUrl(next);
				expect(isSafeUrl(relative, []), JSON.stringify(relative)).toBe(true);
				const link = allowedUrl(next, DEFAULT_SCHEMES.link);
				expect(isSafeUrl(link, DEFAULT_SCHEMES.link), JSON.stringify(link)).toBe(true);
				const image = allowedUrl(next, DEFAULT_SCHEMES.image);
				expect(isSafeUrl(image, DEFAULT_SCHEMES.image), JSON.stringify(image)).toBe(true);
				for (const url of [relative, image]) {
					for (const { nodes } of carriers(url)) expect(() => render(nodes)).not.toThrow();
				}
			});
		});
	}
});

/** The website rules, so injected nodes also pass through layout before rendering. */
const RULES = () => [leadParagraph(), wrapSections({ level: 2, breakOn: ['Note'] })];

function expectRejected(next: Random, entry: Injection): void {
	const { source, line, column } = withInjection(next, entry);
	const firstLine = between(next, 1, 30);
	const doc = parseMarkdown(source, 'f.md', firstLine);
	const nodes = applyLayout(doc.blocks, RULES(), 'f.md', { headingLevels: { min: 2, max: 3 }, imports: [] });
	let error: unknown = null;
	try {
		renderSvelte(doc, nodes, OPTIONS, 'f.md');
	} catch (caught) {
		error = caught;
	}
	expect(error, entry.name).toBeInstanceOf(MarkdownError);
	const { file, line: got, column: gotColumn } = error as MarkdownError;
	expect([file, got, gotColumn], entry.name).toEqual(['f.md', line + firstLine - 1, column]);
}

describe('render fuzz: every unsafe URL and bad prop from the injection table throws before compile', () => {
	for (const seed of fuzzSeeds()) {
		it(`seed ${seed}`, () => {
			runSeeded(seed, fuzzIterations(), (next) => expectRejected(next, pick(next, RENDER_INJECTIONS)));
		});
	}

	it.each(RENDER_INJECTIONS.map((entry) => [entry.name, entry] as const))('%s, in every seed', (_, entry) => {
		for (const seed of fuzzSeeds()) expectRejected(prng(seed), entry);
	});
});
