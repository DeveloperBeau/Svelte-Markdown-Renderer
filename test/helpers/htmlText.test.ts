/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { collapse } from '../fuzz/generate.js';
import { fuzzIterations, fuzzSeeds, pick, runSeeded } from '../fuzz/prng.js';
import { between, oneIn, some } from '../fuzz/rng.js';
import { blockTexts } from './htmlText.js';

describe('blockTexts: each block kind', () => {
	it.each(['p', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'dt', 'dd', 'blockquote'])('reads <%s> as one block', (tag) => {
		expect(blockTexts(`<div><${tag}> a  <b>b</b>\n c </${tag}></div>`)).toEqual(['a b c']);
	});

	it('does not treat <h1>, <div>, <section>, <ul> or <span> as blocks', () => {
		expect(blockTexts('<h1>a</h1><div>b<section>c<ul>d</ul></section><span>e</span></div>')).toEqual([]);
	});

	it('reads a component root marked data-block as one block', () => {
		expect(blockTexts('<div data-block="">a <span>b</span></div><div data-block>c</div>')).toEqual(['a b', 'c']);
	});

	it('reads an empty block as an empty text', () => {
		expect(blockTexts('<p></p><div data-block=""><!----></div>')).toEqual(['', '']);
	});

	it('keeps <pre> text exactly, without collapsing', () => {
		expect(blockTexts('<pre><!---->\n  a  \n\tb <code> c </code></pre>')).toEqual(['\n  a  \n\tb  c ']);
	});

	it('reads the outermost block only', () => {
		expect(blockTexts('<blockquote><p>a</p> <p>b</p></blockquote><ul><li><p>c</p></li></ul>')).toEqual(['a b', 'c']);
	});

	it('reads image alt text in place, and ignores comments', () => {
		expect(blockTexts('<p>a <img src="x" alt="b c"/><!-- d --> e</p><p><img src="y"/></p>')).toEqual(['a b c e', '']);
	});

	it('reads blocks in document order, at any depth', () => {
		expect(blockTexts('<main><section><h2>a</h2><div><p>b</p></div></section><p>c</p></main>')).toEqual(['a', 'b', 'c']);
	});
});

describe('blockTexts: extra tags', () => {
	const html = '<div><section> a  b </section><figure> c  d </figure><aside><p>e</p></aside></div>';

	it('reads no extra tags by default', () => {
		expect(blockTexts(html)).toEqual(['e']);
	});

	it('reads extra block tags collapsed and extra exact tags as written, outermost only', () => {
		expect(blockTexts(html, { blocks: ['section', 'aside'], exact: ['figure'] })).toEqual(['a b', ' c  d ', 'e']);
		expect(blockTexts(html, { blocks: ['div'] })).toEqual(['a b c d e']);
		expect(blockTexts(html, { exact: ['figure'] })).toEqual([' c  d ', 'e']);
	});

	it('still reads pre exactly when other exact tags are given', () => {
		expect(blockTexts('<pre> a  b </pre><nav> c </nav>', { exact: ['nav'] })).toEqual([' a  b ', ' c ']);
	});
});

describe('blockTexts: entities', () => {
	it('decodes named and numeric entities', () => {
		expect(blockTexts('<p>&lt;div&gt; &amp;copy; &copy; &#123;x&#x7D; &quot;</p>')).toEqual(['<div> &copy; © {x} "']);
	});

	it('decodes entities in <pre> and in alt text', () => {
		expect(blockTexts('<pre>&lt;/script&gt;</pre><p><img alt="&amp;lt;"/></p>')).toEqual(['</script>', '&lt;']);
	});
});

describe('blockTexts: failure', () => {
	it('throws a clear error for malformed HTML, naming the problem and its position', () => {
		expect(() => blockTexts('<p>a</p>\n<p b="1" b="2">x</p>')).toThrow('Malformed HTML at 2:11: duplicate-attribute');
	});

	it('throws for an unclosed comment, an unclosed tag and a self-closed non-void element', () => {
		expect(() => blockTexts('<p>a<!-- b')).toThrow('Malformed HTML at 1:11: eof-in-comment');
		expect(() => blockTexts('<p a=1 b c=">')).toThrow('Malformed HTML at 1:14: eof-in-tag');
		expect(() => blockTexts('<p>a</p><a/>')).toThrow(
			'Malformed HTML at 1:9: non-void-html-element-start-tag-with-trailing-solidus'
		);
	});
});

const TAGS = ['p', 'h2', 'h6', 'li', 'dt', 'dd', 'blockquote', 'pre'];
const PIECES = ['a', ' ', '  ', '\n', '\t', '<', '>', '&', '"', "'", '{', '}', '&copy;', '</script>', '\\', '`', 'é', '☃'];

/** Escapes text for an HTML text node. */
function escape(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

describe('blockTexts: fuzz', () => {
	for (const seed of fuzzSeeds()) {
		it(`random block lists round-trip, seed ${seed}`, () => {
			runSeeded(seed, fuzzIterations(), (next) => {
				const blocks = some(next, 0, 5, () => {
					const tag = pick(next, TAGS);
					const text = some(next, 0, 6, () => pick(next, PIECES)).join('');
					// A newline right after <pre> is dropped by the HTML parser, so start the text with another character.
					const body = tag === 'pre' ? `x${text}` : text;
					return { tag, body, wrapped: oneIn(next, 2) };
				});
				const html = blocks
					.map(({ tag, body, wrapped }) => {
						const inner = `<${tag}>${escape(body)}</${tag}>`;
						return wrapped ? `<div>${inner}</div>` : inner;
					})
					.join(' '.repeat(between(next, 0, 2)));
				expect(blockTexts(html)).toEqual(blocks.map(({ tag, body }) => (tag === 'pre' ? body : collapse(body))));
			});
		});
	}
});
