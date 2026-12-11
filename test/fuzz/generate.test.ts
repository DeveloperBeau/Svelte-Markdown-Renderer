/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import type { Block, Inline } from '../../src/entities/tree.js';
import { parseMarkdown } from '../../src/domain/parse.js';
import { DEFAULT_SCHEMES, isSafeUrl } from '../../src/domain/url.js';
import { blockText, collapse, inlineText, URL_POOLS, validDocument, withInjection } from './generate.js';
import { INJECTIONS, RENDER_INJECTIONS, UNSAFE_URLS, wrap } from './injections.js';
import { FIXED_SEEDS, prng, type Random } from './prng.js';
import { between, int, oneIn, some } from './rng.js';

const NAMES = [
	'table row',
	'setext heading (=)',
	'setext heading (-)',
	'heading level 1',
	'heading level 4',
	'quote holding a heading',
	'lowercase HTML tag',
	'inline HTML tag',
	'HTML comment',
	'svelte tag',
	'reference link',
	'link definition',
	'autolink',
	'hard break (spaces)',
	'hard break (backslash)',
	'nested list',
	'empty list item',
	'component mid-paragraph',
	'text after a component',
	'unclosed fence',
	'fence info with two words',
	'unclosed **',
	'unclosed *',
	'delimiter touching no text',
	'unclosed [',
	'unclosed code span',
	'unclosed component',
	'blank line in component children',
	'nesting past 16',
	'link with no text',
	'link with only an empty image',
	'prop expression (operator)',
	'prop expression (call)',
	'identifier not imported',
	'identifier for href',
	'bad prop name',
	'reserved prop name',
	'directive prop',
	'spread prop',
	'reserved component name',
	'member component',
	'second script',
	'second style',
	'script attribute',
	'dynamic import',
	'statement after an import',
	'statement on the next line',
	'code in a template literal',
	'data: specifier',
	'https: specifier',
	'protocol-relative specifier',
	'absolute specifier',
	'built-in specifier',
	'reserved import name',
	'unbalanced ( in a URL',
	'table without a leading pipe',
	'ordered list not starting at 1',
	'ordered list skipping a number',
	'lazy quote continuation',
	'rule of four dashes',
	'rule of stars',
	'rule of underscores',
	'closing hashes',
	'plus list marker',
	'indented code',
	'blank line inside a list',
	'block syntax in component children',
	'trailing spaces after a rule',
	'trailing spaces after a component',
	'trailing spaces after a style',
	'trailing spaces on a fence',
	'tab before a list marker',
	'spaced thematic break',
	'underscore thematic break with spaces',
	'tabbed thematic break',
	'star thematic break with spaces',
	'indented continuation after a blank line in a list',
	'indented marker after a blank line in a list',
	'tabbed marker after a blank line in a list',
	'unmatched ( before a space in a URL',
	'tab at a block start',
	'indented list marker',
	'indented heading',
	'indented marker in a paragraph',
	'indented rule in a list',
	'parenthesis ordered marker',
	'spaces then a tab at a block start',
	'heading inside a list item',
	'quote inside a list item',
	'empty nested item',
	'nested item on the same line',
	'heading inside an ordered item',
	'four-space marker in a paragraph',
	'parent segment in a package subpath'
];

const DOCS_PER_SEED = 60;

function documents() {
	return FIXED_SEEDS.flatMap((seed) => {
		const next = prng(seed);
		return Array.from({ length: DOCS_PER_SEED }, () => validDocument(next));
	});
}

function inlineKinds(nodes: Inline[], into: Set<string>): void {
	for (const node of nodes) {
		into.add(node.kind);
		if ('children' in node) inlineKinds(node.children, into);
	}
}

function kindsOf(blocks: Block[], inline: Set<string>, props: Set<string>): string[] {
	return blocks.flatMap((block) => {
		if (block.kind === 'heading' || block.kind === 'paragraph') inlineKinds(block.children, inline);
		if (block.kind === 'list') block.items.forEach((entry) => inlineKinds(entry, inline));
		if (block.kind === 'component') {
			inlineKinds(block.children ?? [], inline);
			for (const value of block.props.values()) props.add(value.kind);
		}
		return block.kind === 'quote' ? [block.kind, ...kindsOf(block.children, inline, props)] : [block.kind];
	});
}

/** The normalised line an error position points into, from that column on. */
function textAt(source: string, line: number, column: number): string {
	const rows = source.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
	return (rows[line - 1] as string).slice(column - 1);
}

describe('validDocument', () => {
	it('produces every block, inline and prop kind across the fixed seeds', () => {
		const blocks = new Set<string>();
		const inline = new Set<string>();
		const props = new Set<string>();
		let scripts = 0;
		let styles = 0;
		for (const { source } of documents()) {
			const parsed = parseMarkdown(source, 'f.md', 1);
			for (const kind of kindsOf(parsed.blocks, inline, props)) blocks.add(kind);
			if (parsed.script !== null) scripts++;
			if (parsed.style !== null) styles++;
		}
		expect([...blocks].sort()).toEqual(['codeBlock', 'component', 'heading', 'list', 'paragraph', 'quote', 'rule']);
		expect([...inline].sort()).toEqual(['code', 'em', 'image', 'link', 'strong', 'text']);
		expect([...props].sort()).toEqual(['boolean', 'identifier', 'number', 'string']);
		expect(scripts).toBeGreaterThan(0);
		expect(styles).toBeGreaterThan(0);
	});

	it('wraps sources in LF, CRLF and a BOM', () => {
		const sources = documents().map((doc) => doc.source);
		expect(sources.some((s) => s.includes('\r\n'))).toBe(true);
		expect(sources.some((s) => s.includes('\n') && !s.includes('\r'))).toBe(true);
		expect(sources.some((s) => s.startsWith('\uFEFF'))).toBe(true);
		expect(sources.some((s) => !s.startsWith('\uFEFF'))).toBe(true);
	});

	it('matches hand-written models for three seeds', () => {
		const models = [1, 2, 3].map((seed) => {
			const next = prng(seed);
			return [validDocument(next), validDocument(next)].map((doc) => {
				expect(doc.model.text).toEqual(doc.model.blocks.map(blockText));
				return doc.model.blocks.map((block, k) => [block.kind, doc.model.text[k]]);
			});
		});
		expect(models).toEqual(
			[
				[
					[
						[
							"quote",
							"a|b } {x} café x1 {x} {x}"
						]
					],
					[
						[
							"rule",
							""
						],
						[
							"component",
							"a|b <div> *a* {y} \\ ! a_b ! tab here ☃"
						],
						[
							"quote",
							"! [ &copy; #tag #tag"
						]
					]
				],
				[
					[
						[
							"paragraph",
							"} Beta [ 1 < 2 a_b {x} tab here Beta *"
						],
						[
							"quote",
							"logo *b* Beta a|b tab here } a_b #tag #tag &copy;"
						]
					],
					[
						[
							"paragraph",
							"! <div> *a* {y} \\ ☃"
						],
						[
							"paragraph",
							"a`b } * alpha a_b <div> *a* {y} \\ Beta a|b 1 < 2 !"
						],
						[
							"rule",
							""
						]
					]
				],
				[
					[
						[
							"quote",
							"} ☃ <div> *a* {y} \\ x ] y alpha ☃ {x} {x} x alpha x ] y a_b #tag"
						]
					],
					[
						[
							"quote",
							"<div> *a* {y} \\ } a_b a|b &copy; tab here <div> *a* {y} \\ ☃ logo *b* a|b {x} \\ a|b ! tab here ☃ a`b 1 < 2 1 < 2 &copy; alpha {x} alpha ☃ <div> *a* {y} \\ x1 alpha x1 1 < 2 #tag _ 1 < 2"
						],
						[
							"component",
							"Beta _ a|b x a`b Beta"
						],
						[
							"heading",
							"&copy;"
						]
					]
				]
			]
		);
	});
});

describe('validDocument URLs', () => {
	/** Every link href, image src and string href prop in the model, as [kind, url] pairs (props count as links). */
	function urls(value: unknown): [string, string][] {
		if (Array.isArray(value)) return value.flatMap(urls);
		if (typeof value !== 'object' || value === null) return [];
		const node = value as Record<string, unknown>;
		const props = node.kind === 'component' ? (node.props as [string, { kind: string; value: unknown }][]) : [];
		const own: [string, string][] = [
			...(node.kind === 'link' ? [['link', node.href as string] as [string, string]] : []),
			...(node.kind === 'image' ? [['image', node.src as string] as [string, string]] : []),
			...props.filter(([name, value]) => name === 'href' && value.kind === 'string').map(([, value]): [string, string] => ['link', value.value as string])
		];
		return [...own, ...Object.values(node).flatMap(urls)];
	}

	const docs = (poolName: 'render' | 'parse') =>
		FIXED_SEEDS.flatMap((seed) => {
			const next = prng(seed);
			return Array.from({ length: DOCS_PER_SEED }, () => validDocument(next, poolName));
		});

	it('draws parse-pool URLs with backslashes and every parse-only value, which the render pool never holds', () => {
		const parse = docs('parse').flatMap((doc) => urls(doc.model.blocks));
		expect(parse.some(([, url]) => url.includes('\\'))).toBe(true);
		for (const url of ['x\\*y', 'a\\b\\', '//cdn.x/a', 'javascript:void(0)']) {
			for (const kind of ['link', 'image']) expect(parse.some((found) => found[0] === kind && found[1] === url), `${kind} ${url}`).toBe(true);
		}
		expect(parse.some(([kind, url]) => kind === 'image' && url === 'mailto:a@b.c')).toBe(true);
		const render = docs('render').flatMap((doc) => urls(doc.model.blocks));
		expect(render.length).toBeGreaterThan(0);
		expect(render.filter(([, url]) => url.includes('\\') || url.startsWith('//'))).toEqual([]);
	});

	it('lists the pools, and a parse-pool document leaves later render-pool output unchanged', () => {
		expect(URL_POOLS.parse.image).toEqual([...URL_POOLS.render.image, 'x\\*y', 'a\\b\\', '//cdn.x/a', 'javascript:void(0)', 'mailto:a@b.c']);
		expect(URL_POOLS.parse.link).toEqual(URL_POOLS.parse.image);
		expect(URL_POOLS.render.link).toEqual([...URL_POOLS.render.image, 'mailto:a@b.c']);
		expect(URL_POOLS.render.href).toEqual(['plain', '{x} }', '</script>', "it's"]);
		expect(URL_POOLS.parse.href).toEqual(['plain', '{x} }', '\\ &copy;', '</script>', "it's", 'x\\*y', 'a\\b\\', '//cdn.x/a', 'javascript:void(0)', 'mailto:a@b.c']);
		// withInjection always draws from the render pool, so a parse-pool document before it must not change it.
		const injected = () => {
			const next = prng(11);
			return Array.from({ length: 40 }, () => withInjection(next, INJECTIONS[0] as (typeof INJECTIONS)[0]).source);
		};
		const before = injected();
		const next = prng(7);
		for (let k = 0; k < 20; k++) validDocument(next, 'parse');
		expect(injected()).toEqual(before);
		expect(before.some((source) => source.includes('](x*y)'))).toBe(true);
	});

	it('uses only URLs the renderer accepts with the default schemes', () => {
		const found = documents().flatMap((doc) => urls(doc.model.blocks));
		expect(new Set(found.map(([kind]) => kind))).toEqual(new Set(['link', 'image']));
		for (const [kind, url] of found) {
			expect(isSafeUrl(url, kind === 'link' ? DEFAULT_SCHEMES.link : DEFAULT_SCHEMES.image), `${kind} ${url}`).toBe(true);
		}
		expect(found.some(([kind, url]) => kind === 'link' && url.startsWith('mailto:'))).toBe(true);
		expect(found.some(([kind, url]) => kind === 'link' && url === '</script>')).toBe(true);
	});
});

describe('validDocument sources', () => {
	it('match hand-written sources for three seeds', () => {
		const sources = [1, 2, 3].flatMap((seed) => {
			const next = prng(seed);
			return [validDocument(next).source, validDocument(next).source];
		});
		expect(sources).toEqual([
			"\uFEFF>[a|b *} {x} café* x1](x*y)\r\n>\t{x}\r\n>\r\n> {x}\r\n \t\r\n<style>\r\n\t:global(p) { color: red; }\r\n</style>",
			"\uFEFF<style>\n\t:global(p) { color: red; }\n</style>\n \t\n---\n \t\n<Note kind={1} level\n\topen={true}>\n*a|b `<div> *a* {y} \\` !*\n\t*a_b **!** tab\there ☃*\n</Note>\n\n> [!](mailto:a@b.c)\n> \\[\n>\n>[&copy; #tag #tag](/p?q=1#h)",
			"[} **Beta \\[ **1 < 2** a_b** {x}](mailto:a@b.c)\r\n\ttab\there Beta \\*\r\n\r\n>![logo *b*](https://x.dev/a)\r\n>\t![](https://x.dev/a)\r\n>\r\n> *Beta ![](https://en.wikipedia.org/wiki/A_(b)) a|b tab\there*\r\n> **} a_b *#tag ![](f(a(b))) #tag* &copy;**\r\n \t\r\n<style>\r\n\t:global(p) { color: red; }\r\n</style>",
			"[!](/p?q=1#h)\r\n\t`<div> *a* {y} \\` ☃\r\n \t\r\n`` a`b `` \r\n**} \\* [alpha **a_b** `<div> *a* {y} \\` Beta](/p?q=1#h) a|b**\r\n\t*1 < 2* [!](https://en.wikipedia.org/wiki/A_(b))\r\n\r\n---",
			"> ![](/p?q=1#h) \r\n> ![](https://x.dev/a) [} *☃ `<div> *a* {y} \\` ![x \\] y](x*y) alpha* *☃ **{x} {x} `x` alpha** ![x \\] y](x*y) a_b* #tag](https://en.wikipedia.org/wiki/A_(b))",
			"\uFEFF>`<div> *a* {y} \\`\n>\t[} *a_b *a|b* &copy; tab\there* `<div> *a* {y} \\` ☃](x*y) ![logo *b*](./rel)\n>\n> [a|b {x} \\\\ a|b](https://en.wikipedia.org/wiki/A_(b)) *! [tab\there **☃ `` a`b `` 1 < 2** 1 < 2 &copy;](/p?q=1#h) *alpha {x} *alpha ☃ `<div> *a* {y} \\` x1* alpha* x1* [1 < 2 *#tag* \\_ 1 < 2](https://en.wikipedia.org/wiki/A_(b))\n\n\n<script lang=\"ts\">\nimport Icon from './Icon.svelte';\nimport { size as iconSize } from '$lib/sizes';\nimport * as data from '@scope/data/sub';\n</script>\n\n\n<Note\n\tkind={false} level={3.25} open=\"\\ &copy;\">Beta \\_ *a|b `x` `` a`b `` Beta*</Note>\n\n## &copy;"
		]);
	});

	it('use every value from the generator pools', () => {
		const all = documents()
			.map((doc) => doc.source.replace(/\r\n/g, '\n'))
			.join('\n\n');
		const expected = [
			'](https://x.dev/a)',
			'](/p?q=1#h)',
			'](./rel)',
			'](mailto:a@b.c)',
			'](x*y)',
			'](https://en.wikipedia.org/wiki/A_(b))',
			'](f(a(b)))',
			'="plain"',
			'="{x} }"',
			'="\\ &copy;"',
			'="</script>"',
			'="it\'s"',
			'={true}',
			'={false}',
			'=\'"q"\'',
			'={1}',
			'={-2}',
			'={3.25}',
			'={Icon}',
			'={iconSize}',
			'={data}',
			'\n  *a* <div>\n',
			'\n\t{x}  \n',
			'\n# not a heading\n',
			'\n- not a list\n',
			'\n</script>\n```',
			'```ts\n',
			'```c++\n',
			'````\n',
			'```\n```',
			"';\nimport "
		];
		expect(expected.filter((value) => !all.includes(value))).toEqual([]);
		expect(all).toMatch(/<(?:Note|Callout2|A_b)[^<]*[^/]>\n[^<]/);
		expect(all).toMatch(/<(?:Note|Callout2|A_b)[^\n<]*[^/]>[^\n<]/);
		expect(all).toMatch(/\n\t(?:kind|level|open|href|value)[\s/>]/);
	});

	it('puts code blocks with blank lines and several lines in the model', () => {
		const code = documents().flatMap((doc) =>
			doc.model.blocks.flatMap((block) => (block.kind === 'codeBlock' ? [block.value] : []))
		);
		expect(code.some((value) => value !== '' && value.split('\n').includes(''))).toBe(true);
		expect(code.some((value) => value.includes('\n'))).toBe(true);
	});

	it('makes ordered lists of ten or more items and escapes a hash', () => {
		const lists = documents().flatMap((doc) => doc.model.blocks.flatMap((block) => (block.kind === 'list' ? [block] : [])));
		expect(lists.some((list) => list.ordered && list.items.length >= 10)).toBe(true);
		expect(lists.some((list) => list.ordered && list.items.length === 11)).toBe(true);
		expect(lists.every((list) => list.items.length <= 3 || list.ordered)).toBe(true);
		expect(documents().some((doc) => doc.source.includes('\\#'))).toBe(true);
	});

	it('follows a list with every other kind of block', () => {
		const after = new Set<string>();
		for (const { model } of documents()) {
			model.blocks.forEach((block, k) => {
				if (k > 0 && model.blocks[k - 1]?.kind === 'list') after.add(block.kind);
			});
		}
		expect([...after].sort()).toEqual(['codeBlock', 'component', 'heading', 'paragraph', 'quote', 'rule']);
	});

	it('places a script or style first and last', () => {
		const sources = documents().map((doc) => doc.source.replace(/^\uFEFF/, ''));
		expect(sources.some((s) => /^<(?:script|style)/.test(s))).toBe(true);
		expect(sources.some((s) => /<\/(?:script|style)>$/.test(s))).toBe(true);
	});
});

describe('withInjection', () => {
	it.each(INJECTIONS.map((entry) => [entry.name, entry] as const))('places "%s" at its stated position', (_, entry) => {
		const lines = new Set<number>();
		for (const seed of FIXED_SEEDS) {
			const next = prng(seed);
			for (let k = 0; k < 4; k++) {
				const { source, line, column } = withInjection(next, entry);
				expect(column).toBe(entry.column);
				expect(textAt(source, line, column).startsWith(entry.at)).toBe(true);
				expect(textAt(source, line - entry.line, 1).startsWith((entry.source.split('\n')[0] as string))).toBe(true);
				if (entry.atEnd === true) {
					expect(source.replace(/\r\n/g, '\n').endsWith(entry.source)).toBe(true);
				}
				lines.add(line - entry.line);
			}
		}
		expect(lines.has(1)).toBe(entry.atEnd !== true);
		expect([...lines].some((line) => line > 1)).toBe(true);
	});

	it('never adds a script or style to the document', () => {
		for (const seed of FIXED_SEEDS) {
			const next = prng(seed);
			for (let k = 0; k < DOCS_PER_SEED; k++) {
				const { source } = withInjection(next, INJECTIONS[0] as (typeof INJECTIONS)[0]);
				expect(source).not.toMatch(/<script|<style/);
			}
		}
	});

	it('places injections last as well as earlier', () => {
		let last = 0;
		for (const seed of FIXED_SEEDS) {
			const next = prng(seed);
			for (const entry of INJECTIONS.filter((e) => e.atEnd !== true)) {
				const { source } = withInjection(next, entry);
				if (source.replace(/\r\n/g, '\n').endsWith(entry.source)) last++;
			}
		}
		expect(last).toBeGreaterThan(0);
	});

	it('lists every injection by name', () => {
		expect(INJECTIONS.map((entry) => entry.name)).toEqual(NAMES);
	});

	it('alternates * and ** when nesting', () => {
		const entry = INJECTIONS.find((e) => e.name === 'nesting past 16') as (typeof INJECTIONS)[0];
		expect(entry.source.startsWith('*a **a *a **a ')).toBe(true);
		expect(entry.source.endsWith('a b')).toBe(true);
	});

	it('lists injections with positions inside their source', () => {
		expect(INJECTIONS.filter((entry) => entry.at === '').map((entry) => entry.name)).toEqual([
			'blank line in component children',
			'blank line inside a list',
			'indented continuation after a blank line in a list',
			'indented marker after a blank line in a list',
			'tabbed marker after a blank line in a list'
		]);
		for (const entry of INJECTIONS) {
			const row = entry.source.split('\n')[entry.line] as string;
			expect(row.slice(entry.column - 1).startsWith(entry.at), entry.name).toBe(true);
		}
		expect(INJECTIONS.filter((entry) => entry.atEnd === true).map((entry) => entry.name)).toEqual(['unclosed fence']);
	});
});

describe('RENDER_INJECTIONS', () => {
	it('lists every render injection by name', () => {
		expect(RENDER_INJECTIONS.map((entry) => entry.name)).toEqual([
			'javascript: link',
			'mixed-case vbscript: link',
			'data: image',
			'file: image',
			'image inside a link',
			'unsafe link in a list',
			'unsafe link in a heading',
			'unsafe link in a quote',
			'unsafe link in component children',
			'javascript: href prop',
			'data: src prop',
			'vbscript: src prop'
		]);
	});

	it('states positions inside their source, and none goes last', () => {
		for (const entry of RENDER_INJECTIONS) {
			const row = entry.source.split('\n')[entry.line] as string;
			expect(row.slice(entry.column - 1).startsWith(entry.at), entry.name).toBe(true);
			expect(entry.at, entry.name).not.toBe('');
			expect(entry.atEnd, entry.name).toBeUndefined();
		}
	});

	it('parses: each one is for the renderer to reject', () => {
		for (const entry of RENDER_INJECTIONS) {
			expect(() => parseMarkdown(entry.source, 'f.md', 1), entry.name).not.toThrow();
		}
	});
});

describe('UNSAFE_URLS', () => {
	it('lists the Review Focus 3 cases', () => {
		expect(UNSAFE_URLS).toEqual([
			'javascript:alert(1)',
			'JavaScript:alert(1)',
			'VBScript:msgbox(1)',
			'DATA:text/html,x',
			' javascript:alert(1)',
			'\x01javascript:alert(1)',
			'java\tscript:alert(1)',
			'jav\nascript:alert(1)'
		]);
	});
});

describe('wrap', () => {
	const constant =
		(value: number): Random =>
		() =>
			value;

	it('keeps LF and adds a BOM on a low draw', () => {
		expect(wrap(constant(0), 'a\nb')).toEqual({ source: '\uFEFFa\nb', eol: '\n', bom: true });
	});

	it('uses CRLF and no BOM on a high draw', () => {
		expect(wrap(constant(0.99), 'a\nb\nc')).toEqual({ source: 'a\r\nb\r\nc', eol: '\r\n', bom: false });
	});
});

describe('oracle text', () => {
	const t = (value: string): Inline => ({ kind: 'text', value });
	const pos = { line: 1, column: 1 };

	it('collapses whitespace runs and trims', () => {
		expect(collapse(' a \t\n b  ')).toBe('a b');
	});

	it('reads text, code and image alt in order', () => {
		expect(
			inlineText([
				t('a '),
				{ kind: 'strong', children: [t('b'), { kind: 'em', children: [t('c')] }] },
				{ kind: 'code', value: ' d ' },
				{ kind: 'link', href: 'x', children: [t('e')], ...pos },
				{ kind: 'image', src: 'y', alt: 'f', ...pos }
			])
		).toBe('a bc d ef');
	});

	it('reads each block kind', () => {
		const para: Block = { kind: 'paragraph', children: [t(' p\n q ')], ...pos };
		expect(blockText(para)).toBe('p q');
		expect(blockText({ kind: 'heading', level: 2, children: [t('h  i')], ...pos })).toBe('h i');
		expect(blockText({ kind: 'list', ordered: false, items: [[t('a')], [t('b ')]], ...pos })).toBe('a b');
		expect(blockText({ kind: 'quote', children: [para, para], ...pos })).toBe('p q p q');
		expect(blockText({ kind: 'codeBlock', lang: null, value: ' x\n\ty ', ...pos })).toBe(' x\n\ty ');
		expect(blockText({ kind: 'rule', ...pos })).toBe('');
		const props = new Map();
		expect(blockText({ kind: 'component', name: 'A', props, children: null, ...pos })).toBe('');
		expect(blockText({ kind: 'component', name: 'A', props, children: [t(' c ')], ...pos })).toBe('c');
	});
});

describe('rng helpers', () => {
	const draws = <T>(make: (next: Random) => T, count = 2000): T[] => {
		const next = prng(42);
		return Array.from({ length: count }, () => make(next));
	};

	it('int covers [0, max)', () => {
		expect([...new Set(draws((next) => int(next, 3)))].sort()).toEqual([0, 1, 2]);
	});

	it('between covers [min, max]', () => {
		expect([...new Set(draws((next) => between(next, 2, 4)))].sort()).toEqual([2, 3, 4]);
	});

	it('oneIn is true about one time in n', () => {
		const hits = draws((next) => oneIn(next, 4)).filter(Boolean).length;
		expect(hits).toBeGreaterThan(400);
		expect(hits).toBeLessThan(600);
	});

	it('some makes between min and max values', () => {
		const lengths = draws((next) => some(next, 1, 3, () => 'v'), 500);
		expect([...new Set(lengths.map((list) => list.length))].sort()).toEqual([1, 2, 3]);
		expect(lengths.flat().every((value) => value === 'v')).toBe(true);
	});
});
