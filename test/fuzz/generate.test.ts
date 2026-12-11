/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import type { Block, Inline } from '../../src/entities/tree.js';
import { parseMarkdown } from '../../src/domain/parse.js';
import { blockText, collapse, inlineText, validDocument, withInjection } from './generate.js';
import { INJECTIONS, wrap } from './injections.js';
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
	'reserved import name'
];

const DOCS_PER_SEED = 40;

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
				expect(doc.model.text).toEqual(doc.model.blocks.map((block) => block.text));
				return doc.model.blocks.map((block) => [block.kind, block.text]);
			});
		});
		expect(models).toEqual([
			[
				[['quote', 'a|b } {x} café x1 {x} {x}']],
				[
					['rule', ''],
					['component', ''],
					['component', '! tab here [a](b) x ] y']
				]
			],
			[
				[
					['paragraph', '} Beta ` 1 < 2 a_b {x} tab here Beta *'],
					['quote', 'logo *b* Beta a|b tab here } a_b #tag #tag &copy;']
				],
				[
					['paragraph', '! <div> *a* {y} \\ ☃'],
					['paragraph', 'a`b } * alpha a_b <div> *a* {y} \\ Beta a|b 1 < 2 !'],
					['rule', '']
				]
			],
			[
				[['quote', '} ☃ <div> *a* {y} \\ x ] y alpha ☃ {x} {x} x alpha x ] y a_b #tag']],
				[
					[
						'quote',
						'<div> *a* {y} \\ } a_b a|b &copy; tab here <div> *a* {y} \\ ☃ logo *b* a|b {x} ] a|b ! tab here ☃ a`b 1 < 2 1 < 2 &copy; alpha {x} alpha ☃ <div> *a* {y} \\ x1 alpha x1 1 < 2 #tag * 1 < 2'
					],
					['component', 'Beta *'],
					['component', '[a](b) tab here']
				]
			]
		]);
	});
});

describe('validDocument sources', () => {
	it('match hand-written sources for three seeds', () => {
		const sources = [1, 2, 3].flatMap((seed) => {
			const next = prng(seed);
			return [validDocument(next).source, validDocument(next).source];
		});
		expect(sources).toEqual([
				"\uFEFF>[a|b *} {x} café* x1](./rel)\r\n>\t{x}\r\n>\r\n> {x}\r\n \t\r\n<style>\r\n\tp { color: red; }\r\n</style>",
				"\uFEFF---\r\n\r\n\r\n<Note\r\n\tkind=\"plain\" level={true}\r\n\topen=\"</script>\" />\r\n\r\n<A_b\r\n\tlevel>\r\n**!**\r\ntab\there `\t[a](b)` ![x \\] y](mailto:a@b.c)\r\n</A_b>",
				"[} **Beta \\` **1 < 2** a_b** {x}](x\\*y)\r\n\ttab\there Beta \\*\r\n\r\n>![logo *b*](https://x.dev/a)\r\n>\t![](https://x.dev/a)\r\n>\r\n> *Beta ![](mailto:a@b.c) a|b tab\there*\r\n> **} a_b *#tag ![](x\\*y) #tag* &copy;**\r\n \t\r\n<style>\r\n\tp { color: red; }\r\n</style>",
				"[!](/p?q=1#h)\r\n\t`<div> *a* {y} \\` ☃\r\n \t\r\n`` a`b `` \r\n**} \\* [alpha **a_b** `<div> *a* {y} \\` Beta](https://x.dev/a) a|b**\r\n\t*1 < 2* [!](./rel)\r\n\r\n---",
				"> ![](/p?q=1#h) \r\n> ![](https://x.dev/a) [} *☃ `<div> *a* {y} \\` ![x \\] y](./rel) alpha* *☃ **{x} {x} `x` alpha** ![x \\] y](mailto:a@b.c) a_b* #tag](./rel)",
				">`<div> *a* {y} \\`\n>\t[} *a_b *a|b* &copy; tab\there* `<div> *a* {y} \\` ☃](./rel) ![logo *b*](/p?q=1#h)\n>\n> [a|b {x} \\] a|b](mailto:a@b.c) *! [tab\there **☃ `` a`b `` 1 < 2** 1 < 2 &copy;](/p?q=1#h) *alpha {x} *alpha ☃ `<div> *a* {y} \\` x1* alpha* x1* [1 < 2 *#tag* \\* 1 < 2](mailto:a@b.c)\n\n<script>\nimport Icon from './Icon.svelte';\nimport { size as iconSize } from '$lib/sizes';\nimport * as data from '@scope/data/sub';\n</script>\n\n<Note kind={false} level='\"q\"' open>*Beta* \\*</Note>\n \t\n<style>\n\tp { color: red; }\n</style>\n\n\n<A_b level={1} kind={true}>`\t[a](b)` *tab\there*</A_b>",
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
			'](x\\*y)',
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
		const code = documents().flatMap((doc) => doc.model.blocks.filter((block) => block.kind === 'codeBlock'));
		expect(code.some((block) => block.text !== '' && block.text.split('\n').includes(''))).toBe(true);
		expect(code.some((block) => block.text.includes('\n'))).toBe(true);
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
			'blank line in component children'
		]);
		for (const entry of INJECTIONS) {
			const row = entry.source.split('\n')[entry.line] as string;
			expect(row.slice(entry.column - 1).startsWith(entry.at), entry.name).toBe(true);
		}
		expect(INJECTIONS.filter((entry) => entry.atEnd === true).map((entry) => entry.name)).toEqual(['unclosed fence']);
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
