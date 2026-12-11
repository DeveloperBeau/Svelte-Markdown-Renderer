/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { builtinModules } from 'node:module';
import { describe, expect, it } from 'vitest';
import { MarkdownError } from '../src/entities/MarkdownError.js';
import type { Block, Inline, MarkdownDocument } from '../src/entities/tree.js';
import { parseMarkdown } from '../src/domain/parse.js';
import { findDynamicImport, parseScript } from '../src/domain/script.js';

const t = (value: string): Inline => ({ kind: 'text', value });
const strong = (...children: Inline[]): Inline => ({ kind: 'strong', children });
const em = (...children: Inline[]): Inline => ({ kind: 'em', children });
const code = (value: string): Inline => ({ kind: 'code', value });
const link = (href: string, line: number, column: number, ...children: Inline[]): Inline => ({
	kind: 'link',
	href,
	children,
	line,
	column
});
const img = (src: string, alt: string, line: number, column: number): Inline => ({ kind: 'image', src, alt, line, column });
const p = (line: number, column: number, ...children: Inline[]): Block => ({ kind: 'paragraph', children, line, column });

function doc(body: string, levels?: { min: number; max: number }): MarkdownDocument {
	return parseMarkdown(body, 'post.md', 1, levels === undefined ? undefined : { headingLevels: levels });
}
const blocks = (body: string) => doc(body).blocks;

function failure(run: () => unknown): MarkdownError {
	try {
		run();
	} catch (error) {
		expect(error).toBeInstanceOf(MarkdownError);
		return error as MarkdownError;
	}
	throw new Error('expected a MarkdownError');
}

/** The error position and message for a body that must fail. */
function fails(body: string, levels?: { min: number; max: number }): [number, number, string] {
	const error = failure(() => doc(body, levels));
	expect(error.file).toBe('post.md');
	return [error.line, error.column, error.message];
}

const at = (body: string) => fails(body).slice(0, 2);

describe('parseMarkdown: blocks', () => {
	it('parses an empty body', () => {
		expect(doc('')).toEqual({ script: null, style: null, blocks: [] });
	});

	it('parses a paragraph', () => {
		expect(blocks('Hello world')).toEqual([p(1, 1, t('Hello world'))]);
	});

	it('joins paragraph lines with a newline', () => {
		expect(blocks('one\ntwo\nthree')).toEqual([p(1, 1, t('one\ntwo\nthree'))]);
	});

	it('separates paragraphs with blank lines', () => {
		expect(blocks('one\n\n\ntwo')).toEqual([p(1, 1, t('one')), p(4, 1, t('two'))]);
	});

	it('parses level 2 and 3 headings', () => {
		expect(blocks('## Two\n### Three *x*')).toEqual([
			{ kind: 'heading', level: 2, children: [t('Two')], line: 1, column: 1 },
			{ kind: 'heading', level: 3, children: [t('Three '), em(t('x'))], line: 2, column: 1 }
		]);
	});

	it('takes the heading range from options', () => {
		expect(blocks('## a')).toHaveLength(1);
		expect(doc('#### four\n##### five', { min: 4, max: 5 }).blocks).toEqual([
			{ kind: 'heading', level: 4, children: [t('four')], line: 1, column: 1 },
			{ kind: 'heading', level: 5, children: [t('five')], line: 2, column: 1 }
		]);
	});

	it('rejects headings outside the range', () => {
		expect(fails('# Title')).toEqual([1, 1, 'Expected a heading level from 2 to 3, but found level 1.']);
		expect(at('#### four')).toEqual([1, 1]);
		expect(at('text\n\n## ok\n\n# no', )).toEqual([5, 1]);
		expect(fails('### three', { min: 2, max: 2 })).toEqual([
			1,
			1,
			'Expected a heading level from 2 to 2, but found level 3.'
		]);
	});

	it('rejects a heading with no text', () => {
		expect(fails('##')).toEqual([1, 1, 'Expected heading text after "##".']);
		expect(at('##  ')).toEqual([1, 1]);
	});

	it('treats a hash with no space as text', () => {
		expect(blocks('#tag and ##x')).toEqual([p(1, 1, t('#tag and ##x'))]);
	});

	it('lets a heading end a paragraph', () => {
		expect(blocks('para\n## Head')).toEqual([
			p(1, 1, t('para')),
			{ kind: 'heading', level: 2, children: [t('Head')], line: 2, column: 1 }
		]);
	});

	it('parses an unordered list', () => {
		expect(blocks('- one\n- *two*')).toEqual([
			{ kind: 'list', ordered: false, items: [[t('one')], [em(t('two'))]], line: 1, column: 1 }
		]);
	});

	it('parses an ordered list', () => {
		expect(blocks('1. one\n2. two\n3. three')).toEqual([
			{ kind: 'list', ordered: true, items: [[t('one')], [t('two')], [t('three')]], line: 1, column: 1 }
		]);
	});

	it('continues a list item on the next line', () => {
		expect(blocks('- one\n  more\n- two')).toEqual([
			{ kind: 'list', ordered: false, items: [[t('one\n  more')], [t('two')]], line: 1, column: 1 }
		]);
	});

	it('ends a list at a blank line or a different marker', () => {
		expect(blocks('- a\n\n1. b\n- c\n\npara')).toEqual([
			{ kind: 'list', ordered: false, items: [[t('a')]], line: 1, column: 1 },
			{ kind: 'list', ordered: true, items: [[t('b')]], line: 3, column: 1 },
			{ kind: 'list', ordered: false, items: [[t('c')]], line: 4, column: 1 },
			p(6, 1, t('para'))
		]);
		expect(blocks('1. a\n- b')).toEqual([
			{ kind: 'list', ordered: true, items: [[t('a')]], line: 1, column: 1 },
			{ kind: 'list', ordered: false, items: [[t('b')]], line: 2, column: 1 }
		]);
	});

	it('lets a list end a paragraph', () => {
		expect(blocks('para\n- a')).toEqual([
			p(1, 1, t('para')),
			{ kind: 'list', ordered: false, items: [[t('a')]], line: 2, column: 1 }
		]);
	});

	it('rejects an empty list item', () => {
		expect(fails('- a\n- ')).toEqual([2, 1, 'Expected text after the list marker.']);
		expect(at('1. ')).toEqual([1, 1]);
	});

	it('treats a marker with no space as text', () => {
		expect(blocks('-a\n1.b')).toEqual([p(1, 1, t('-a\n1.b'))]);
	});

	it('rejects a nested list', () => {
		expect(fails('- a\n  - b')).toEqual([2, 3, 'Expected a flat list: nested lists are not supported.']);
		expect(fails('1. a\n\t2. b')).toEqual([2, 1, 'Expected no tab at the start of a block: tabs are not indentation.']);
		expect(at('- a\n \t- b')).toEqual([2, 1]);
		expect(at('- a\n   1. b')).toEqual([2, 4]);
	});

	it('parses a block quote of paragraphs', () => {
		expect(blocks('> one\n>two\n>\n> three')).toEqual([
			{ kind: 'quote', children: [p(1, 3, t('one\ntwo')), p(4, 3, t('three'))], line: 1, column: 1 }
		]);
	});

	it('positions inline content inside a quote', () => {
		expect(blocks('> a [x](y)')).toEqual([
			{ kind: 'quote', children: [p(1, 3, t('a '), link('y', 1, 5, t('x')))], line: 1, column: 1 }
		]);
		expect(at('> a\n> b **c')).toEqual([2, 5]);
	});

	it('ends a quote at a blank line', () => {
		expect(blocks('> a\n\nb')).toEqual([
			{ kind: 'quote', children: [p(1, 3, t('a'))], line: 1, column: 1 },
			p(3, 1, t('b'))
		]);
	});

	it('rejects a lazy quote continuation', () => {
		expect(fails('> quoted\ncontinued')).toEqual([2, 1, 'Expected ">" at the start of this line, or a blank line to end the quote.']);
		expect(at('> a\n## h')).toEqual([2, 1]);
	});

	it('rejects anything but paragraphs inside a quote', () => {
		expect(fails('> ## h')).toEqual([1, 3, 'Expected only paragraphs inside a block quote.']);
		expect(at('> - a')).toEqual([1, 3]);
		expect(at('>> a')).toEqual([1, 2]);
		expect(at('> ```')).toEqual([1, 3]);
		expect(at('> ---')).toEqual([1, 3]);
		expect(at('> <Note />')).toEqual([1, 3]);
		expect(at('> a\n> b\n> ---')).toEqual([3, 3]);
	});

	it('parses fenced code verbatim', () => {
		expect(blocks('```\n  *a*\t<div>\n\n{x}  \n```')).toEqual([
			{ kind: 'codeBlock', lang: null, value: '  *a*\t<div>\n\n{x}  ', line: 1, column: 1 }
		]);
	});

	it('keeps the fence language word', () => {
		expect(blocks('```ts\nlet a;\n```\n\n```c++ \t\nx\n```')).toEqual([
			{ kind: 'codeBlock', lang: 'ts', value: 'let a;', line: 1, column: 1 },
			{ kind: 'codeBlock', lang: 'c++', value: 'x', line: 5, column: 1 }
		]);
	});

	it('parses an empty fence and a longer fence', () => {
		expect(blocks('```\n```\n````\n```\n`````')).toEqual([
			{ kind: 'codeBlock', lang: null, value: '', line: 1, column: 1 },
			{ kind: 'codeBlock', lang: null, value: '```', line: 3, column: 1 }
		]);
	});

	it('rejects a fence info string that is not one word', () => {
		expect(fails('```js title\nx\n```')).toEqual([1, 4, 'Expected at most one language word after the fence.']);
		expect(at('```{x}\n```')).toEqual([1, 4]);
	});

	it('rejects an unclosed fence', () => {
		expect(fails('para\n\n```js\nx\n``')).toEqual([3, 1, 'Expected a closing ``` fence.']);
		expect(at('````\n```')).toEqual([1, 1]);
	});

	it('lets a fence end a paragraph', () => {
		expect(blocks('a\n```\nb\n```')).toEqual([
			p(1, 1, t('a')),
			{ kind: 'codeBlock', lang: null, value: 'b', line: 2, column: 1 }
		]);
	});

	it('parses a horizontal rule', () => {
		expect(blocks('a\n\n---\n\nb\n\n--- ')).toEqual([
			p(1, 1, t('a')),
			{ kind: 'rule', line: 3, column: 1 },
			p(5, 1, t('b')),
			{ kind: 'rule', line: 7, column: 1 }
		]);
	});

	it('treats a short dash run as text', () => {
		expect(blocks('--\n\n-- a')).toEqual([p(1, 1, t('--')), p(3, 1, t('-- a'))]);
	});

	it('rejects rules other than exactly ---', () => {
		const message = 'Expected exactly "---" for a horizontal rule.';
		expect(fails('----')).toEqual([1, 1, message]);
		expect(fails('a\n\n***')).toEqual([3, 1, message]);
		expect(fails('___ ')).toEqual([1, 1, message]);
		expect(at('a\n*****')).toEqual([2, 1]);
		expect(at('-----\t')).toEqual([1, 1]);
	});

	it('rejects a setext heading', () => {
		expect(fails('Title\n===')).toEqual([2, 1, 'Expected an ATX heading ("## Title"): setext headings are not supported.']);
		expect(at('Title\n---')).toEqual([2, 1]);
		expect(at('Title\n-')).toEqual([2, 1]);
		expect(at('a\nb\n=  ')).toEqual([3, 1]);
		expect(at('- a\n===')).toEqual([2, 1]);
	});

	it('treats an equals line at a block start as text', () => {
		expect(blocks('===\n\na = b')).toEqual([p(1, 1, t('===')), p(3, 1, t('a = b'))]);
	});

	it('rejects a table row', () => {
		expect(fails('| a | b |')).toEqual([1, 1, 'Expected no tables: they are not supported.']);
		expect(at('text\n|---|')).toEqual([2, 1]);
	});

	it('keeps a pipe inside text', () => {
		expect(blocks('a | b')).toEqual([p(1, 1, t('a | b'))]);
	});

	it('rejects raw HTML at a block start', () => {
		expect(fails('<div>x</div>')).toEqual([1, 1, 'Expected no raw HTML tags: write "\\<" for a literal "<".']);
		expect(fails('<!-- note -->')).toEqual([1, 1, 'Expected no HTML comments.']);
		expect(at('</Note>')).toEqual([1, 1]);
		expect(fails('<svelte:head />')).toEqual([1, 1, 'Expected no svelte: tags.']);
		expect(at('<scripts>')).toEqual([1, 1]);
		expect(at('<styles>')).toEqual([1, 1]);
	});

	it('treats a lone angle bracket at a block start as text', () => {
		expect(blocks('< 3 and <= 4')).toEqual([p(1, 1, t('< 3 and <= 4'))]);
	});

	it('positions blocks from the first line of the body', () => {
		const result = parseMarkdown('a\n\n## b', 'post.md', 7);
		expect(result.blocks.map((b) => b.line)).toEqual([7, 9]);
		const error = failure(() => parseMarkdown('a\n\n# b', 'post.md', 7));
		expect([error.line, error.column]).toEqual([9, 1]);
	});
});

describe('parseMarkdown: whitespace', () => {
	it('normalises CRLF to LF', () => {
		expect(blocks('a\r\nb\r\n\r\n```\r\nx\r\ny\r\n```')).toEqual([
			p(1, 1, t('a\nb')),
			{ kind: 'codeBlock', lang: null, value: 'x\ny', line: 4, column: 1 }
		]);
	});

	it('drops a leading BOM', () => {
		expect(blocks('\uFEFF## a')).toEqual([{ kind: 'heading', level: 2, children: [t('a')], line: 1, column: 1 }]);
		expect(at('\uFEFF# a')).toEqual([1, 1]);
	});

	it('keeps a BOM that is not leading', () => {
		expect(blocks('a\uFEFF')).toEqual([p(1, 1, t('a\uFEFF'))]);
	});

	it('ignores one trailing space', () => {
		expect(blocks('a \nb \n\n## c ')).toEqual([
			p(1, 1, t('a\nb')),
			{ kind: 'heading', level: 2, children: [t('c')], line: 4, column: 1 }
		]);
	});

	it('ignores any whitespace on a blank line', () => {
		expect(blocks('a\n \t  \nb')).toEqual([p(1, 1, t('a')), p(3, 1, t('b'))]);
	});

	it('rejects two or more trailing spaces at the first of them', () => {
		expect(fails('ab  \ncd')).toEqual([1, 3, 'Expected no trailing spaces: hard line breaks are not supported.']);
		expect(at('x\nab   ')).toEqual([2, 3]);
		expect(at('- a  ')).toEqual([1, 4]);
		expect(at('## h  ')).toEqual([1, 5]);
		expect(at('> q  ')).toEqual([1, 4]);
	});

	it('rejects a trailing backslash', () => {
		expect(fails('ab\\\ncd')).toEqual([1, 3, 'Expected no trailing backslash: hard line breaks are not supported.']);
		expect(at('ab\\')).toEqual([1, 3]);
	});

	it('keeps an escaped trailing backslash', () => {
		expect(blocks('ab\\\\\ncd')).toEqual([p(1, 1, t('ab\\\ncd'))]);
	});

	it('keeps tabs as literal text, never indentation', () => {
		expect(blocks('lead\ttab\t\n\ttabbed - not a list\n\t#tag')).toEqual([p(1, 1, t('lead\ttab\t\n\ttabbed - not a list\n\t#tag'))]);
		expect(blocks('   three spaces')).toEqual([p(1, 1, t('   three spaces'))]);
	});

	it('keeps tabs inside code', () => {
		expect(blocks('`\ta\t`\n\n```\n\tx\n```')).toEqual([
			p(1, 1, code('\ta\t')),
			{ kind: 'codeBlock', lang: null, value: '\tx', line: 3, column: 1 }
		]);
	});

	it('keeps a trailing tab after a space', () => {
		expect(blocks('a \t')).toEqual([p(1, 1, t('a \t'))]);
	});
});

describe('parseMarkdown: inline', () => {
	it('parses strong, emphasis and code', () => {
		expect(blocks('a **b** *c* `d`')).toEqual([
			p(1, 1, t('a '), strong(t('b')), t(' '), em(t('c')), t(' '), code('d'))
		]);
	});

	it('nests emphasis', () => {
		expect(blocks('**a *b* c** *d **e***')).toEqual([
			p(1, 1, strong(t('a '), em(t('b')), t(' c')), t(' '), em(t('d '), strong(t('e'))))
		]);
		expect(blocks('***a***')).toEqual([p(1, 1, strong(em(t('a'))))]);
		expect(blocks('***a* b**')).toEqual([p(1, 1, strong(em(t('a')), t(' b')))]);
	});

	it('handles intraword delimiters', () => {
		expect(blocks('a*b*c x**y**z')).toEqual([p(1, 1, t('a'), em(t('b')), t('c x'), strong(t('y')), t('z'))]);
		expect(blocks('*a***b**')).toEqual([p(1, 1, em(t('a')), strong(t('b')))]);
	});

	it('spans emphasis across lines', () => {
		expect(blocks('*a\nb*')).toEqual([p(1, 1, em(t('a\nb')))]);
	});

	it('parses code spans with longer delimiters', () => {
		expect(blocks('``a`b`` ` `` ` x')).toEqual([p(1, 1, code('a`b'), t(' '), code(' `` '), t(' x'))]);
		expect(blocks('` a `')).toEqual([p(1, 1, code(' a '))]);
	});

	it('keeps code span content verbatim', () => {
		expect(blocks('`**x** [a](b) <div> \\* {y}`')).toEqual([p(1, 1, code('**x** [a](b) <div> \\* {y}'))]);
	});

	it('rejects an unclosed code span', () => {
		expect(fails('a `b')).toEqual([1, 3, 'Expected a closing ` for this code span.']);
		expect(at('a ``b`')).toEqual([1, 3]);
		expect(at('`a\nb`')).toEqual([1, 1]);
	});

	it('rejects an empty code span', () => {
		expect(fails('a `` b')).toEqual([1, 3, 'Expected a closing `` for this code span.']);
	});

	it('parses a link', () => {
		expect(blocks('see [the *docs*](https://x.dev/a?b=c#d) now')).toEqual([
			p(1, 1, t('see '), link('https://x.dev/a?b=c#d', 1, 5, t('the '), em(t('docs'))), t(' now'))
		]);
	});

	it('parses a link containing code', () => {
		expect(blocks('[`pkg`](https://x)')).toEqual([p(1, 1, link('https://x', 1, 1, code('pkg')))]);
	});

	it('positions a link on a later line', () => {
		expect(blocks('a\nb [c](d)')).toEqual([p(1, 1, t('a\nb '), link('d', 2, 3, t('c')))]);
	});

	it('does not process escapes inside URLs', () => {
		expect(blocks('[a](x\\*y)')).toEqual([p(1, 1, link('x\\*y', 1, 1, t('a')))]);
	});

	it('parses an image', () => {
		expect(blocks('an ![a *b* \\] c](/i.png)')).toEqual([p(1, 1, t('an '), img('/i.png', 'a *b* ] c', 1, 4))]);
		expect(blocks('![](x.png)')).toEqual([p(1, 1, img('x.png', '', 1, 1))]);
	});

	it('parses an image inside a link', () => {
		expect(blocks('[![logo](l.png)](/home)')).toEqual([p(1, 1, link('/home', 1, 1, img('l.png', 'logo', 1, 2)))]);
	});

	it('rejects a link with no accessible text', () => {
		expect(fails('a [](x)')).toEqual([1, 3, 'Expected link text: a link needs text a reader can hear.']);
		expect(at('[![](i)](x)')).toEqual([1, 1]);
		expect(at('[![](i)![](j)](x)')).toEqual([1, 1]);
		expect(at('[ ](x)')).toEqual([1, 1]);
		expect(at('[** **](x)')).toEqual([1, 2]);
	});

	it('accepts link text from code, emphasis or image alt', () => {
		expect(blocks('[![a](i)](x)')).toHaveLength(1);
		expect(blocks('[*a*](x)')).toHaveLength(1);
		expect(blocks('[`a`](x)')).toHaveLength(1);
		expect(blocks('[![](i) a](x)')).toHaveLength(1);
	});

	it('rejects an empty or spaced URL', () => {
		expect(fails('[a]()')).toEqual([1, 4, 'Expected a URL inside "()".']);
		expect(fails('[a](b c)')).toEqual([1, 6, 'Expected no whitespace inside a URL.']);
		expect(at('![a](b\tc)')).toEqual([1, 7]);
	});

	it('rejects an unclosed URL', () => {
		expect(fails('[a](b')).toEqual([1, 4, 'Expected a closing ")" for this "(".']);
		expect(at('![a](b')).toEqual([1, 5]);
		expect(at('[a](b\nc)')).toEqual([1, 6]);
		expect(fails('[a](b\t')).toEqual([1, 4, 'Expected a closing ")" for this "(".']);
		expect(fails('[a](b\tc)')).toEqual([1, 6, 'Expected no whitespace inside a URL.']);
	});

	it('rejects a reference link', () => {
		expect(fails('a [b][c]')).toEqual([1, 3, 'Expected "(" after "]": reference links are not supported.']);
		expect(at('[a]: https://x')).toEqual([1, 1]);
		expect(at('[a] b')).toEqual([1, 1]);
		expect(at('![a][b]')).toEqual([1, 1]);
		expect(at('[a]')).toEqual([1, 1]);
	});

	it('rejects a nested link', () => {
		expect(fails('[a [b](c)](d)')).toEqual([1, 4, 'Expected no link inside a link.']);
	});

	it('rejects an unclosed bracket', () => {
		expect(fails('a [b')).toEqual([1, 3, 'Expected a closing "]" for this "[".']);
		expect(at('a ![b')).toEqual([1, 3]);
		expect(at('![a [b](c)')).toEqual([1, 5]);
	});

	it('keeps a stray closing bracket as text', () => {
		expect(blocks('a ] b')).toEqual([p(1, 1, t('a ] b'))]);
	});

	it('rejects unclosed emphasis', () => {
		expect(fails('a **b')).toEqual([1, 3, 'Expected a closing "**".']);
		expect(fails('a *b')).toEqual([1, 3, 'Expected a closing "*".']);
		expect(at('**a\n\nb**')).toEqual([1, 1]);
		expect(at('*a **b*')).toEqual([1, 4]);
		expect(at('**a *b**')).toEqual([1, 5]);
		expect(at('[a *b](c)')).toEqual([1, 4]);
		expect(at('*a [b* c](d)')).toEqual([1, 4]);
	});

	it('rejects a delimiter that touches no text', () => {
		expect(fails('a * b')).toEqual([1, 3, 'Expected "*" to touch text: write "\\*" for a literal asterisk.']);
		expect(at('a **')).toEqual([1, 3]);
		expect(at('**')).toEqual([1, 1]);
		expect(at('a ** b')).toEqual([1, 3]);
	});

	it('rejects a closing delimiter with no opener', () => {
		expect(fails('a* b')).toEqual([1, 2, 'Expected an opening "*" before this one.']);
		expect(at('a** b')).toEqual([1, 2]);
	});

	it('caps inline nesting at 16 levels', () => {
		const open = (n: number) => Array.from({ length: n }, (_, i) => (i % 2 === 0 ? '*' : '**') + 'a ').join('');
		const close = (n: number) =>
			Array.from({ length: n }, (_, i) => 'b' + ((n - 1 - i) % 2 === 0 ? '*' : '**')).join(' ');
		expect(blocks(open(16) + close(16))).toHaveLength(1);
		const deep = open(17) + close(17);
		const column = open(16).length + 1;
		expect(fails(deep)).toEqual([1, column, 'Expected at most 16 levels of nested inline formatting.']);
		expect(at('[' + open(16) + close(16) + '](x)')).toEqual([1, 2 + open(15).length]);
	});

	it('applies backslash escapes', () => {
		expect(blocks('\\* \\_ \\` \\[ \\] \\\\ \\<div>')).toEqual([p(1, 1, t('* _ ` [ ] \\ <div>'))]);
	});

	it('keeps other backslashes and look-alike code as text', () => {
		expect(blocks('\\a {x} } &copy; _u_ a < b ! \\> </')).toEqual([p(1, 1, t('\\a {x} } &copy; _u_ a < b ! \\> </'))]);
	});

	it('rejects raw HTML and components inside text', () => {
		expect(fails('a <b>x</b>')).toEqual([1, 3, 'Expected no raw HTML tags: write "\\<" for a literal "<".']);
		expect(fails('a <Note />')).toEqual([1, 3, 'Expected a component on its own line, not inside a paragraph.']);
		expect(fails('a <!-- c -->')).toEqual([1, 3, 'Expected no HTML comments.']);
		expect(at('a </b>')).toEqual([1, 3]);
	});

	it('rejects an autolink', () => {
		expect(fails('see <https://x.dev>')).toEqual([1, 5, 'Expected [text](url): autolinks are not supported.']);
		expect(at('<mailto:a@b.c>')).toEqual([1, 1]);
		expect(at('a <A+b.c-d:x>')).toEqual([1, 3]);
	});
});

describe('parseMarkdown: components', () => {
	const comp = (name: string, props: [string, unknown][], children: Inline[] | null, line = 1, column = 1) => ({
		kind: 'component',
		name,
		props: new Map(props),
		children,
		line,
		column
	});
	const withScript = '<script>\nimport x from "./x.js";\nimport { y as Yy } from "$lib/y";\n</script>\n';

	it('parses a self-closing component with props', () => {
		expect(blocks('<Note a="t" b=\'u\' c={1.5} d={-2} e={true} f={false} g />')).toEqual([
			comp(
				'Note',
				[
					['a', { kind: 'string', value: 't', line: 1, column: 9 }],
					['b', { kind: 'string', value: 'u', line: 1, column: 15 }],
					['c', { kind: 'number', value: 1.5, line: 1, column: 21 }],
					['d', { kind: 'number', value: -2, line: 1, column: 29 }],
					['e', { kind: 'boolean', value: true, line: 1, column: 36 }],
					['f', { kind: 'boolean', value: false, line: 1, column: 45 }],
					['g', { kind: 'boolean', value: true, line: 1, column: 53 }]
				],
				null
			)
		]);
	});

	it('parses a component with no props', () => {
		expect(blocks('<Note/>\n<A_1 />')).toEqual([comp('Note', [], null), comp('A_1', [], null, 2)]);
	});

	it('keeps string props verbatim', () => {
		const [block] = blocks('<Note a="{x} } \\ &copy; </script> \'q\'" />');
		expect(block).toMatchObject({ props: new Map([['a', { kind: 'string', value: "{x} } \\ &copy; </script> 'q'" }]]) });
	});

	it('spreads a tag over several lines', () => {
		expect(blocks('<Note\n\ta="1"\n  b={2}\n/>')).toEqual([
			comp(
				'Note',
				[
					['a', { kind: 'string', value: '1', line: 2, column: 4 }],
					['b', { kind: 'number', value: 2, line: 3, column: 5 }]
				],
				null
			)
		]);
		expect(blocks('<Note a="x\ny" />')).toEqual([
			comp('Note', [['a', { kind: 'string', value: 'x\ny', line: 1, column: 9 }]], null)
		]);
	});

	it('parses inline children', () => {
		expect(blocks('<Note kind="x">Some *text*</Note>')).toEqual([
			comp('Note', [['kind', { kind: 'string', value: 'x', line: 1, column: 12 }]], [t('Some '), em(t('text'))])
		]);
	});

	it('parses children on their own lines', () => {
		expect(blocks('<Note>\nline [a](b)\ntwo\n</Note>\n\nafter')).toEqual([
			comp('Note', [], [t('line '), link('b', 2, 6, t('a')), t('\ntwo')]),
			p(6, 1, t('after'))
		]);
		expect(blocks('<Note>a\n</Note>')).toEqual([comp('Note', [], [t('a')])]);
		expect(blocks('<Note>\na</Note>')).toEqual([comp('Note', [], [t('a')])]);
	});

	it('parses empty children', () => {
		expect(blocks('<Note></Note>\n<Note>\n</Note>')).toEqual([comp('Note', [], []), comp('Note', [], [], 2)]);
	});

	it('lets a component end a paragraph', () => {
		expect(blocks('a\n<Note />')).toEqual([p(1, 1, t('a')), comp('Note', [], null, 2)]);
	});

	it('accepts imported identifier props', () => {
		const result = doc(withScript + '<Note a={x} b={ Yy } />');
		expect(result.blocks).toEqual([
			comp(
				'Note',
				[
					['a', { kind: 'identifier', name: 'x', line: 5, column: 9 }],
					['b', { kind: 'identifier', name: 'Yy', line: 5, column: 15 }]
				],
				null,
				5
			)
		]);
	});

	it('accepts an identifier prop before the script', () => {
		expect(blocks('<Note a={x} />\n\n' + withScript)).toHaveLength(1);
	});

	it('rejects an identifier that is not imported', () => {
		expect(fails('<Note a={x} />')).toEqual([1, 9, 'Expected "x" to be imported in the <script>.']);
		expect(at(withScript + '<Note a={x} />\n<Note b={nope} />')).toEqual([6, 9]);
	});

	it('rejects an identifier for an href or src prop', () => {
		expect(fails(withScript + '<Note href={x} />')).toEqual([
			5,
			12,
			'Expected a string for "href": a URL prop can not be checked when it is an identifier.'
		]);
		expect(at(withScript + '<Note src={x} />')).toEqual([5, 11]);
	});

	it('rejects prop expressions', () => {
		expect(fails('<Note a={a + b} />')).toEqual([
			1,
			9,
			'Expected a string, number, true, false or an imported name inside "{}".'
		]);
		expect(at('<Note a={f()} />')).toEqual([1, 9]);
		expect(at('<Note a={} />')).toEqual([1, 9]);
		expect(at('<Note a={1e3} />')).toEqual([1, 9]);
		expect(at('<Note a={.5} />')).toEqual([1, 9]);
		expect(at('<Note a={1.} />')).toEqual([1, 9]);
		expect(at('<Note a={"s"} />')).toEqual([1, 9]);
	});

	it('rejects an unclosed prop value', () => {
		expect(fails('<Note a={1 />')).toEqual([1, 9, 'Expected a closing "}".']);
		expect(fails('<Note a="x />')).toEqual([1, 9, 'Expected a closing " for this value.']);
	});

	it('rejects an unquoted value', () => {
		expect(fails('<Note a=b />')).toEqual([1, 8, 'Expected a quoted string or "{" after "=".']);
		expect(at('<Note a=')).toEqual([1, 8]);
	});

	it('rejects bad prop names', () => {
		expect(fails('<Note 1a="x" />')).toEqual([1, 7, 'Expected a prop name matching ^[A-Za-z_$][\\w$]*$, but found "1a".']);
		expect(at('<Note a-b="x" />')).toEqual([1, 7]);
		expect(fails('<Note on:click="x" />')).toEqual([1, 7, 'Expected a prop name without ":", but found "on:click".']);
		for (const name of ['children', '__proto__', 'constructor', 'prototype']) {
			expect(fails(`<Note ${name}="x" />`)).toEqual([1, 7, `Expected a prop name other than the reserved "${name}".`]);
		}
		expect(fails('<Note {...rest} />')).toEqual([1, 7, 'Expected name="value" props: spread and shorthand props are not supported.']);
		expect(at('<Note {a} />')).toEqual([1, 7]);
	});

	it('accepts dollar and underscore prop names', () => {
		const [block] = blocks('<Note $a="1" _b="2" c9="3" />');
		expect([...(block as { props: ReadonlyMap<string, unknown> }).props.keys()]).toEqual(['$a', '_b', 'c9']);
	});

	it('rejects a repeated prop', () => {
		expect(fails('<Note a="1" a="2" />')).toEqual([1, 13, 'Expected each prop once, but "a" is repeated.']);
	});

	it('rejects bad component names', () => {
		expect(fails('<Smr__X />')).toEqual([1, 2, 'Expected a component name not starting with the reserved "Smr__".']);
		expect(fails('<A.B />')).toEqual([1, 2, 'Expected a component name matching ^[A-Z][A-Za-z0-9_]*$, but found "A.B".']);
		expect(at('<Aé />')).toEqual([1, 2]);
		expect(at('<A-b />')).toEqual([1, 2]);
	});

	it('rejects text after a component', () => {
		expect(fails('<Note /> trailing')).toEqual([1, 10, 'Expected a component on its own line.']);
		expect(at('<Note>a</Note> b')).toEqual([1, 16]);
		expect(blocks('<Note /> \t')).toHaveLength(1);
	});

	it('rejects an unclosed tag or component', () => {
		expect(fails('<Note a="1"')).toEqual([1, 1, 'Expected ">" or "/>" to end the <Note> tag.']);
		expect(fails('para\n\n<Note>\ntext')).toEqual([3, 1, 'Expected a closing </Note>.']);
		expect(at('<Note / >')).toEqual([1, 7]);
	});

	it('rejects a blank line inside component children', () => {
		expect(fails('<Note>\na\n\nb\n</Note>')).toEqual([3, 1, 'Expected inline content: component children can not hold blank lines.']);
	});

	it('rejects a component inside children', () => {
		expect(at('<Note>\n<Other />\n</Note>')).toEqual([2, 1]);
	});

	it('positions inline errors inside children', () => {
		expect(at('<Note>a **b</Note>')).toEqual([1, 9]);
		expect(at('<Note>\n\ta  \n</Note>')).toEqual([2, 3]);
	});
});

describe('parseMarkdown: script and style', () => {
	it('keeps the script source, language and imports', () => {
		const result = doc('<script lang="ts">\nimport Note from "./Note.svelte";\n</script>\n\ntext');
		expect(result.script).toEqual({
			source: '\nimport Note from "./Note.svelte";\n',
			lang: 'ts',
			imports: [{ local: 'Note', imported: 'default', from: './Note.svelte' }]
		});
		expect(result.blocks).toEqual([p(5, 1, t('text'))]);
	});

	it('accepts a plain script', () => {
		expect(doc('<script>import a from "b";</script>').script).toEqual({
			source: 'import a from "b";',
			lang: null,
			imports: [{ local: 'a', imported: 'default', from: 'b' }]
		});
	});

	it('accepts spaces and line breaks inside the open tag', () => {
		expect(doc('<script lang="ts" >\n</script>').script?.lang).toBe('ts');
		expect(doc("<script\n  lang='ts'\n\t>\nimport a from 'b';\n</script>").script).toEqual({
			source: "\nimport a from 'b';\n",
			lang: 'ts',
			imports: [{ local: 'a', imported: 'default', from: 'b' }]
		});
	});

	it('keeps the style verbatim', () => {
		expect(doc('a\n\n<style>\n  p { color: red; }\n</style>\n\nb')).toEqual({
			script: null,
			style: '\n  p { color: red; }\n',
			blocks: [p(1, 1, t('a')), p(7, 1, t('b'))]
		});
		expect(doc('<style >x</style> ').style).toBe('x');
	});

	it('rejects a second script or style', () => {
		expect(fails('<script></script>\n<script></script>')).toEqual([2, 1, 'Expected at most one <script>.']);
		expect(fails('<style></style>\n\n<style></style>')).toEqual([3, 1, 'Expected at most one <style>.']);
	});

	it('rejects style attributes', () => {
		expect(fails('<style lang="scss"></style>')).toEqual([1, 8, 'Expected no attributes on <style>.']);
	});

	it('rejects an unclosed script or style', () => {
		expect(fails('<script>\nimport a from "b";')).toEqual([1, 1, 'Expected a closing </script>.']);
		expect(fails('<style>\np {}')).toEqual([1, 1, 'Expected a closing </style>.']);
		expect(fails('<script lang="ts"')).toEqual([1, 1, 'Expected a closing </script>.']);
		expect(at('<style')).toEqual([1, 1]);
	});

	it('rejects text after a closing tag', () => {
		expect(fails('<style></style> x')).toEqual([1, 17, 'Expected nothing after </style> on its line.']);
		expect(at('<script>\n</script>x')).toEqual([2, 10]);
	});

	it('reports script errors at their place in the file', () => {
		expect(at('para\n\n<script>\nimport a from "b";\nfetch();\n</script>')).toEqual([5, 1]);
		expect(at('<script>import a from "b"; fetch()</script>')).toEqual([1, 28]);
	});
});

describe('parseMarkdown: edge cases', () => {
	it('only treats a leading pipe as a table', () => {
		expect(blocks('a |')).toEqual([p(1, 1, t('a |'))]);
		expect(at('| a')).toEqual([1, 1]);
	});

	it('rejects a link whose emphasis holds only an empty image', () => {
		expect(at('[*![](i)*](x)')).toEqual([1, 1]);
	});

	it('names the problem with a lone delimiter', () => {
		expect(fails('**')).toEqual([1, 1, 'Expected "*" to touch text: write "\\*" for a literal asterisk.']);
	});

	it('names image alt problems', () => {
		expect(fails('a ![b')).toEqual([1, 3, 'Expected a closing "]" for this "[".']);
		expect(fails('![a [b](c)')).toEqual([1, 5, 'Expected no "[" inside image alt text: write "\\[" for a literal one.']);
	});

	it('rejects a tag cut off at the end of the body', () => {
		expect(fails('<Note')).toEqual([1, 1, 'Expected ">" or "/>" to end the <Note> tag.']);
		expect(fails('<Note a')).toEqual([1, 1, 'Expected ">" or "/>" to end the <Note> tag.']);
		expect(fails('<Note / >')).toEqual([1, 7, 'Expected ">" right after "/".']);
	});

	it('ends a prop name at a slash', () => {
		expect(blocks('<Note a/>')).toEqual([
			{ kind: 'component', name: 'Note', props: new Map([['a', { kind: 'boolean', value: true, line: 1, column: 7 }]]), children: null, line: 1, column: 1 }
		]);
	});

	it('reads multi-digit and decimal numbers exactly', () => {
		const [block] = blocks('<Note a={12} b={12.5} c={-0.25} />');
		expect([...(block as { props: ReadonlyMap<string, { value: unknown }> }).props.values()].map((v) => v.value)).toEqual([12, 12.5, -0.25]);
		expect(at('<Note a={x1.5} />')).toEqual([1, 9]);
		expect(at('<Note a={1.5x} />')).toEqual([1, 9]);
		expect(at('<Note a={1x} />')).toEqual([1, 9]);
	});

	it('allows a tab after a closing tag and rejects text after it', () => {
		expect(doc('<style></style>\t').style).toBe('');
		expect(at('<style></style> \tx')).toEqual([1, 18]);
	});

	it('trims a tab after the fence language', () => {
		expect(blocks('```ts\t\nx\n```')).toEqual([{ kind: 'codeBlock', lang: 'ts', value: 'x', line: 1, column: 1 }]);
	});

	it('rejects an indented marker inside a paragraph', () => {
		expect(fails('a\n  - b')).toEqual([2, 3, 'Expected no indentation before a block marker.']);
	});

	it('only rejects a marker that starts an indented list line', () => {
		expect(blocks('- a\n  more - x')).toEqual([
			{ kind: 'list', ordered: false, items: [[t('a\n  more - x')]], line: 1, column: 1 }
		]);
		expect(at('- a\n  10. b')).toEqual([2, 3]);
	});

	it('only rejects a whole line of = or - after a paragraph', () => {
		expect(blocks('a\nb =\n=b')).toEqual([p(1, 1, t('a\nb =\n=b'))]);
	});

	it('only reads script and style tags at the start of a line', () => {
		expect(at(' <script></script>')).toEqual([1, 2]);
		expect(at(' <style></style>')).toEqual([1, 2]);
		expect(fails('<style')).toEqual([1, 1, 'Expected a closing </style>.']);
	});
});

describe('parseMarkdown: what the author wrote is kept or rejected', () => {
	it('keeps balanced parentheses in a URL', () => {
		expect(blocks('[x](https://en.wikipedia.org/wiki/A_(b)) and ![i](f(a(b)).png)')).toEqual([
			p(
				1,
				1,
				link('https://en.wikipedia.org/wiki/A_(b)', 1, 1, t('x')),
				t(' and '),
				img('f(a(b)).png', 'i', 1, 46)
			)
		]);
		expect(blocks('([a](b))')).toEqual([p(1, 1, t('('), link('b', 1, 2, t('a')), t(')'))]);
	});

	it('rejects an unbalanced "(" in a URL at its position', () => {
		expect(fails('[a](javascript:alert(1')).toEqual([1, 21, 'Expected a closing ")" for this "(".']);
		expect(at('[a](javascript:alert(1)')).toEqual([1, 4]);
		expect(at('![a](b(c(d)')).toEqual([1, 7]);
	});

	it('rejects a table without a leading pipe', () => {
		const message = 'Expected no tables: they are not supported.';
		expect(fails('a | b\n--- | ---\n1 | 2')).toEqual([2, 1, message]);
		expect(fails(':-|-:')).toEqual([1, 1, message]);
		expect(at('- a\n|-')).toEqual([2, 1]);
	});

	it('keeps lines that are not delimiter rows', () => {
		expect(blocks('a | b\n- | x')).toEqual([p(1, 1, t('a | b')), { kind: 'list', ordered: false, items: [[t('| x')]], line: 2, column: 1 }]);
		expect(blocks('x\n:|:')).toEqual([p(1, 1, t('x\n:|:'))]);
		expect(blocks('x\n-:-')).toEqual([p(1, 1, t('x\n-:-'))]);
	});

	it('reads two-digit item numbers', () => {
		const body = Array.from({ length: 10 }, (_, k) => `${k + 1}. i${k + 1}`).join('\n');
		expect(blocks(body)).toEqual([
			{ kind: 'list', ordered: true, items: Array.from({ length: 10 }, (_, k) => [t(`i${k + 1}`)]), line: 1, column: 1 }
		]);
	});

	it('requires ordered lists to count from 1', () => {
		expect(fails('3. three\n4. four')).toEqual([1, 1, 'Expected list item number 1, but found 3.']);
		expect(fails('1. a\n2. b\n4. d')).toEqual([3, 1, 'Expected list item number 3, but found 4.']);
		expect(at('1. a\n\n- b\n\n2. c')).toEqual([5, 1]);
	});

	it('rejects a blank line inside a list', () => {
		const message = 'Expected no blank line inside a list: it would split the list in two.';
		expect(fails('- a\n\n- b')).toEqual([2, 1, message]);
		expect(fails('1. a\n \n\n2. b')).toEqual([2, 1, message]);
		expect(blocks('- a\n\npara')).toHaveLength(2);
		expect(blocks('- a\n\n')).toHaveLength(1);
	});

	it('rejects closing hashes on a heading', () => {
		const message = 'Expected no closing "#" sequence on a heading.';
		expect(fails('## Title ##')).toEqual([1, 10, message]);
		expect(fails('## Title\t# \t')).toEqual([1, 10, message]);
		expect(fails('## #')).toEqual([1, 4, message]);
		expect(blocks('## C# and F#x')).toEqual([{ kind: 'heading', level: 2, children: [t('C# and F#x')], line: 1, column: 1 }]);
	});

	it('rejects other list markers', () => {
		expect(fails('+ item')).toEqual([1, 1, 'Expected "- " or "1. " to start a list item.']);
		expect(at('a\n* item')).toEqual([2, 1]);
		expect(blocks('+a')).toEqual([p(1, 1, t('+a'))]);
	});

	it('rejects indented code at a block start', () => {
		expect(fails('    code')).toEqual([1, 1, 'Expected no indented code: use a ``` fence.']);
		expect(at('a\n\n     b')).toEqual([3, 1]);
		expect(at('>     q')).toEqual([1, 3]);
		expect(blocks('a\n    b')).toEqual([p(1, 1, t('a\n    b'))]);
		expect(fails('\t\tb')).toEqual([1, 1, 'Expected no tab at the start of a block: tabs are not indentation.']);
	});

	it('rejects block syntax inside component children', () => {
		const message = 'Expected inline content: component children can not hold block syntax.';
		expect(fails('<Note>\n- a\n</Note>')).toEqual([2, 1, message]);
		expect(at('<Note>\ntext\n## h\n</Note>')).toEqual([3, 1]);
		expect(at('<Note>\ntext\n===\n</Note>')).toEqual([3, 1]);
		expect(at('<Note>\ntext\n-\n</Note>')).toEqual([3, 1]);
		expect(blocks('<Note>- a</Note>')).toHaveLength(1);
		expect(blocks('<Note>\n a = b\n</Note>')).toHaveLength(1);
	});

	it('rejects two trailing spaces on every kind of line', () => {
		const message = 'Expected no trailing spaces: hard line breaks are not supported.';
		expect(fails('---  ')).toEqual([1, 4, message]);
		expect(fails('<Note />  ')).toEqual([1, 9, message]);
		expect(fails('<Note>a</Note>  ')).toEqual([1, 15, message]);
		expect(fails('<Note a="1"  \n b="2" />')).toEqual([1, 12, message]);
		expect(fails('<style></style>  ')).toEqual([1, 16, message]);
		expect(fails('<script></script> \t  ')).toEqual([1, 20, message]);
		expect(fails('```ts  \nx\n```')).toEqual([1, 6, message]);
		expect(fails('```\nx\n```  ')).toEqual([3, 4, message]);
		expect(blocks('<Note a="1" \n b="2" />')).toHaveLength(1);
		expect(blocks('<Note   a="1"   b="2" />')).toHaveLength(1);
		expect(blocks('<Note a="x  \ny" />')).toHaveLength(1);
	});

	it('validates the heading range', () => {
		for (const [min, max] of [
			[0, 3],
			[2, 7],
			[1.5, 3],
			[2, 2.5],
			[4, 3]
		] as const) {
			const error = failure(() => parseMarkdown('a', 'post.md', 1, { headingLevels: { min, max } }));
			expect([error.file, error.line, error.column, error.message]).toEqual([
				'<options>',
				1,
				1,
				`Expected headingLevels min and max to be whole numbers from 1 to 6 with min <= max, but found ${min} and ${max}.`
			]);
		}
		expect(doc('# one\n###### six', { min: 1, max: 6 }).blocks.map((b) => (b as { level: number }).level)).toEqual([1, 6]);
		expect(doc('### three', { min: 3, max: 3 }).blocks).toHaveLength(1);
	});
});

describe('parseMarkdown: standard Markdown shapes that would read differently', () => {
	it('rejects spaced and tabbed thematic breaks', () => {
		const message = 'Expected exactly "---" for a horizontal rule.';
		for (const body of ['- - -', '_ _ _', '-\t-\t-', '* * *', '*  *  *  *', '- --', '__ _\t']) {
			expect(fails(body), JSON.stringify(body)).toEqual([1, 1, message]);
		}
		expect(fails('- - x')).toEqual([1, 3, 'Expected text after the list marker, not another block marker.']);
		expect(blocks('- -_')).toEqual([{ kind: 'list', ordered: false, items: [[t('-_')]], line: 1, column: 1 }]);
	});

	it('reports a thematic break after a list and a blank line as a rule, not a split list', () => {
		// Found by fuzz seed 1576477447: the break was read as a resumed list item.
		const rule = 'Expected exactly "---" for a horizontal rule.';
		expect(fails('- a\n- b\n\n\n- - -')).toEqual([5, 1, rule]);
		expect(fails('- a\n\n- ---')).toEqual([3, 1, rule]);
		// Control: a star break never matches the list marker pattern, so it never reached the changed check.
		expect(fails('1. a\n\n* * *')).toEqual([3, 1, rule]);
		// A dash break after an ordered list: a different marker kind, so it never read as resuming the list.
		expect(fails('1. a\n\n- - -')).toEqual([3, 1, rule]);
	});

	it('rejects an indented line after a blank line in a list', () => {
		const message = 'Expected no blank line inside a list: it would split the list in two.';
		expect(fails('- a\n\n  b')).toEqual([2, 1, message]);
		expect(fails('- a\n\n  - b')).toEqual([2, 1, message]);
		expect(fails('1. a\n\n\t- b')).toEqual([2, 1, message]);
		expect(blocks('- a\n\nb')).toHaveLength(2);
	});

	it('rejects an unmatched "(" before a space in a URL', () => {
		expect(fails('[a](b(c) more')).toEqual([1, 4, 'Expected a closing ")" for this "(".']);
		expect(fails('[a](b(c d')).toEqual([1, 6, 'Expected a closing ")" for this "(".']);
		expect(blocks('[a](b)c)')).toEqual([p(1, 1, link('b', 1, 1, t('a')), t('c)'))]);
	});

	it('rejects a tab at the start of a block', () => {
		const message = 'Expected no tab at the start of a block: tabs are not indentation.';
		expect(fails('\tcode')).toEqual([1, 1, message]);
		expect(fails('a\n\n\t## h')).toEqual([3, 1, message]);
		expect(at('>\tq')).toEqual([1, 2]);
	});

	it('rejects block markers indented by one to three spaces', () => {
		const message = 'Expected no indentation before a block marker.';
		expect(fails('  - a')).toEqual([1, 3, message]);
		expect(fails(' ## h')).toEqual([1, 2, message]);
		expect(fails('   > q')).toEqual([1, 4, message]);
		expect(fails('a\n  - b')).toEqual([2, 3, message]);
		expect(fails('- a\n  ---')).toEqual([2, 3, message]);
		expect(fails('a\n  ===')).toEqual([2, 3, message]);
		expect(fails('a\n\t<Note />')).toEqual([2, 1, 'Expected no tab at the start of a block: tabs are not indentation.']);
		expect(fails('<Note>\n  - a\n</Note>')).toEqual([2, 1, 'Expected inline content: component children can not hold block syntax.']);
		expect(blocks('  text\n  more')).toEqual([p(1, 1, t('  text\n  more'))]);
	});

	it('rejects a parenthesis ordered marker', () => {
		expect(fails('1) a')).toEqual([1, 1, 'Expected "- " or "1. " to start a list item.']);
		expect(at('10) a')).toEqual([1, 1]);
		expect(blocks('1)a')).toEqual([p(1, 1, t('1)a'))]);
	});

	it('escapes a hash', () => {
		expect(blocks('## a \\#')).toEqual([{ kind: 'heading', level: 2, children: [t('a #')], line: 1, column: 1 }]);
		expect(blocks('\\## not a heading')).toEqual([p(1, 1, t('## not a heading'))]);
	});

	it('names the problem with an indented line inside a list', () => {
		expect(fails('- a\n  - b\tc')).toEqual([2, 3, 'Expected a flat list: nested lists are not supported.']);
		expect(fails('- a\n  ## h')).toEqual([2, 3, 'Expected no indentation before a block marker.']);
		expect(fails('a\n\t- b')).toEqual([2, 1, 'Expected no tab at the start of a block: tabs are not indentation.']);
	});

	it('only reads a whole line of dashes, colons and pipes as a delimiter row', () => {
		expect(blocks('x\na|-\n-|a')).toEqual([p(1, 1, t('x\na|-\n-|a'))]);
	});

	it('only starts a script or style at the start of a line', () => {
		expect(at('x <script>')).toEqual([1, 3]);
		expect(at('x <style>')).toEqual([1, 3]);
	});

	it('rejects a tab anywhere in the indentation at a block start', () => {
		const tab = 'Expected no tab at the start of a block: tabs are not indentation.';
		expect(fails('x\n\n \tcode')).toEqual([3, 1, tab]);
		expect(fails('x\n\n  \tcode')).toEqual([3, 1, tab]);
		expect(fails('- a\n \t- b')).toEqual([2, 1, tab]);
		expect(fails('a\n  \t## h')).toEqual([2, 1, tab]);
		expect(blocks('a\n \tb')).toEqual([p(1, 1, t('a\n \tb'))]);
	});

	it('rejects a block marker at the start of a list item', () => {
		const message = 'Expected text after the list marker, not another block marker.';
		expect(fails('- # h')).toEqual([1, 3, message]);
		expect(fails('- > q')).toEqual([1, 3, message]);
		expect(fails('- -')).toEqual([1, 3, message]);
		expect(fails('- - - item')).toEqual([1, 3, message]);
		expect(fails('1. # h')).toEqual([1, 4, message]);
		expect(fails('- 1)')).toEqual([1, 3, message]);
		expect(fails('- +')).toEqual([1, 3, message]);
		expect(fails('- 2.')).toEqual([1, 3, message]);
		expect(fails('- 10.')).toEqual([1, 3, message]);
		expect(fails('- ***')).toEqual([1, 3, message]);
		expect(fails('- ---')).toEqual([1, 1, 'Expected exactly "---" for a horizontal rule.']);
		expect(fails('- <Note />')).toEqual([1, 3, message]);
		expect(fails('-  ## h')).toEqual([1, 4, 'Expected no indentation before a block marker.']);
		expect(fails('- \tx')).toEqual([1, 3, 'Expected no tab at the start of a block: tabs are not indentation.']);
		expect(fails('-     code')).toEqual([1, 3, 'Expected no indented code: use a ``` fence.']);
		expect(blocks('- -1 degrees\n- #hashtag\n- 1.5 litres\n- | x')).toEqual([
			{ kind: 'list', ordered: false, items: [[t('-1 degrees')], [t('#hashtag')], [t('1.5 litres')], [t('| x')]], line: 1, column: 1 }
		]);
	});

	it('names four-space indentation in a continuation', () => {
		const message = 'Expected no block marker after four or more spaces: an indented block inside a paragraph or list item is not supported.';
		expect(fails('a\n    - b')).toEqual([2, 5, message]);
		expect(fails('a\n    # x')).toEqual([2, 5, message]);
		expect(fails('- a\n     - b')).toEqual([2, 6, message]);
		expect(blocks('a\n    b')).toEqual([p(1, 1, t('a\n    b'))]);
	});

	it('reads "- |" as a list item', () => {
		expect(blocks('- |')).toEqual([{ kind: 'list', ordered: false, items: [[t('|')]], line: 1, column: 1 }]);
		expect(at('-|-')).toEqual([1, 1]);
	});
});

describe('parseScript', () => {
	const run = (element: string) => parseScript(element, 'post.md', 1);
	const scriptFails = (element: string): [number, number, string] => {
		const error = failure(() => parseScript(element, 'post.md', 3));
		expect(error.file).toBe('post.md');
		return [error.line, error.column, error.message];
	};
	const scriptAt = (element: string) => scriptFails(element).slice(0, 2);

	it('returns every import binding', () => {
		expect(
			run(
				'<script lang="ts">\nimport A, { b as c, "d-e" as f } from "./x.js";\nimport * as ns from "@s/p/sub";\nimport { d } from "#alias";\nimport "../side.css";\n</script>'
			)
		).toEqual([
			{ local: 'A', imported: 'default', from: './x.js' },
			{ local: 'c', imported: 'b', from: './x.js' },
			{ local: 'f', imported: 'd-e', from: './x.js' },
			{ local: 'ns', imported: '*', from: '@s/p/sub' },
			{ local: 'd', imported: 'd', from: '#alias' }
		]);
	});

	it('skips type-only imports', () => {
		expect(run('<script lang="ts">import type { T } from "z"; import { type U, V } from "w";</script>')).toEqual([
			{ local: 'V', imported: 'V', from: 'w' }
		]);
	});

	it('parses a plain script as JavaScript', () => {
		expect(scriptFails('<script>\nimport type { T } from "z";\n</script>')[2]).toMatch(/^Expected valid JavaScript: /);
		expect(run('<script>import { T } from "z";</script>')).toHaveLength(1);
	});

	it('reports a syntax error at its place', () => {
		expect(scriptFails('<script>\nimport a from "b"\nlet x = ;\n</script>')).toEqual([
			5,
			9,
			'Expected valid JavaScript: Unexpected token'
		]);
		expect(scriptFails('<script lang="ts">\nlet x: = 1;</script>')[2]).toMatch(/^Expected valid TypeScript: /);
	});

	it('reports body errors after a spread-out open tag', () => {
		expect(scriptAt("<script\n  lang='ts'\n>\nfetch();</script>")).toEqual([6, 1]);
		expect(scriptAt("<script\n  lang='ts'\n>\nlet x: = 1;</script>")).toEqual([6, 8]);
	});

	it('accepts dots inside subpath names', () => {
		expect(run("<script>import x from 'pkg/a.b/..c/x...js';</script>")).toHaveLength(1);
	});

	it('survives a very deep expression without a stack overflow', () => {
		const nest = (depth: number) => `<script>import a from 'b';\n${'['.repeat(depth)}${']'.repeat(depth)};</script>`;
		expect(failure(() => run(nest(600))).message).toBe('Expected only import declarations in <script>.');
		expect(failure(() => run(nest(5000))).message).toMatch(/^Expected valid JavaScript: /);
	});

	it('walks a very deep AST without the call stack', () => {
		const found = { type: 'ImportExpression', start: 7 };
		let root: unknown = { type: 'Leaf', start: 0, child: found };
		for (let k = 0; k < 200_000; k++) root = { type: 'Wrap', start: 0, inner: [root] };
		expect(findDynamicImport(root)).toBe(found);
		expect(findDynamicImport({ type: 'Program', start: 0, body: [{ type: 'X', start: 1, loc: null }, 'text', 3] })).toBeNull();
	});

	it('takes parts read by the caller', () => {
		expect(parseScript('<script>import a from "b";</script>', 'post.md', 1, { lang: null, content: 'import c from "d";', contentOffset: 8 })).toEqual([
			{ local: 'c', imported: 'default', from: 'd' }
		]);
	});

	it('accepts an empty script', () => {
		expect(run('<script></script>')).toEqual([]);
		expect(run('<script lang="ts">\n</script>')).toEqual([]);
	});

	it('rejects attributes other than lang="ts"', () => {
		expect(scriptFails('<script context="module"></script>')).toEqual([
			3,
			9,
			'Expected no <script> attribute other than lang="ts", but found "context".'
		]);
		expect(scriptAt('<script module></script>')).toEqual([3, 9]);
		expect(scriptAt('<script lang="ts" generics="T"></script>')).toEqual([3, 19]);
		expect(scriptAt('<script\n\nmodule></script>')).toEqual([5, 1]);
		expect(scriptFails('<script lang="js"></script>')).toEqual([3, 9, 'Expected lang="ts", but found lang="js".']);
		const quoted = 'Expected lang="ts" with a quoted value.';
		expect(scriptFails('<script lang=ts></script>')).toEqual([3, 9, quoted]);
		expect(scriptFails('<script lang="ts\'></script>')).toEqual([3, 9, quoted]);
		expect(scriptFails('<script lang></script>')).toEqual([3, 9, quoted]);
		expect(scriptFails('<script lang "ts"></script>')).toEqual([3, 9, quoted]);
		expect(scriptFails('<script lang="ts" lang="ts"></script>')).toEqual([3, 19, 'Expected lang="ts" once.']);
		expect(scriptFails('<script lang="ts" /></script>')).toEqual([3, 19, 'Expected ">" to end the <script> tag.']);
	});

	it('rejects dynamic import anywhere', () => {
		expect(scriptFails("<script>import('x').then()</script>")).toEqual([3, 9, 'Expected no dynamic import().']);
		expect(scriptAt("<script>import a from 'b';\nf(1, import('x'));</script>")).toEqual([4, 6]);
		expect(scriptAt("<script>[0, import('x')]</script>")).toEqual([3, 13]);
	});

	it('rejects any statement that is not an import', () => {
		const message = 'Expected only import declarations in <script>.';
		expect(scriptFails("<script>import a from 'b'; fetch()</script>")).toEqual([3, 28, message]);
		expect(scriptAt("<script>\nimport a from 'b'\nfetch()\n</script>")).toEqual([5, 1]);
		expect(scriptAt('<script>\nimport a from "b";\n`${fetch()}`;\n</script>')).toEqual([5, 1]);
		expect(scriptAt('<script>let x = 1;</script>')).toEqual([3, 9]);
		expect(scriptAt('<script>export const x = 1;</script>')).toEqual([3, 9]);
		expect(scriptAt('<script lang="ts">import x = require("y");</script>')).toEqual([3, 19]);
	});

	it('rejects reserved local names', () => {
		expect(scriptFails('<script>import metadata from "./m";</script>')).toEqual([
			3,
			16,
			'Expected an import name other than "metadata": it is reserved for generated code.'
		]);
		expect(scriptFails('<script>import { a as Smr__x } from "./m";</script>')).toEqual([
			3,
			23,
			'Expected an import name not starting with "Smr__": the prefix is reserved for generated code.'
		]);
		expect(run('<script>import { metadata as m, Smr__a as b } from "./m";</script>')).toHaveLength(2);
	});

	it.each([
		'./a.js',
		'../a/b.svelte',
		'#lib',
		'#a/b',
		'$lib/x',
		'$app/env',
		'pkg',
		'pkg/sub/path.js',
		'a.b-c_d~e',
		'@scope/name',
		'@scope/name/sub',
		'9lives',
		'-x',
		'~tilde'
	])('accepts the specifier %s', (from) => {
		expect(run(`<script>import x from '${from}';</script>`)).toEqual([{ local: 'x', imported: 'default', from }]);
	});

	it.each([
		'data:text/javascript,1',
		'http://x/a.js',
		'https://x/a.js',
		'file:///a.js',
		'node:fs',
		'/abs.js',
		'//evil.example/x.js',
		'fs',
		'fs/promises',
		'child_process',
		'#/a',
		'$/a',
		'#',
		'$',
		'.',
		'..',
		'.a',
		'_a',
		'Pkg',
		'@scope',
		'@scope/',
		'@/name',
		'@Scope/name',
		'@scope/Name',
		'',
		'a b',
		'a#b',
		'pkg/../../../etc/x.js',
		'pkg/./x',
		'@s/p/..',
		'pkg/a/../b',
		'pkg\\x'
	])('rejects the specifier %s', (from) => {
		const quoted = JSON.stringify(from);
		expect(scriptFails(`<script>\n  import x from ${quoted};</script>`)).toEqual([
			4,
			17,
			`Expected a relative, alias or package import, but found ${quoted}.`
		]);
	});

	it('rejects every Node built-in', () => {
		for (const name of builtinModules) {
			expect(() => run(`<script>import x from '${name}';</script>`), name).toThrow(MarkdownError);
		}
	});
});
