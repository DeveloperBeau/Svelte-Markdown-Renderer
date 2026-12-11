/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { describe, expect, it } from 'vitest';
import type { ElementKind, ElementTarget, RenderOptions } from '../src/entities/elements.js';
import type { LayoutNode, LayoutRule } from '../src/entities/layout.js';
import { MarkdownError } from '../src/entities/MarkdownError.js';
import type { Block, Inline, MarkdownDocument, PropValue, ScriptImport } from '../src/entities/tree.js';
import { allowedTags, DEFAULT_ELEMENTS } from '../src/domain/elements.js';
import { applyLayout, GROUP_ELEMENTS, leadParagraph, wrapSections } from '../src/domain/layout.js';
import { parseMarkdown } from '../src/domain/parse.js';
import { renderSvelte } from '../src/domain/render.js';
import { DEFAULT_SCHEMES } from '../src/domain/url.js';
import { UNSAFE_URLS } from './fuzz/injections.js';
import { blockTexts } from './helpers/htmlText.js';
import { fixture, renderGenerated, useRenderCleanup } from './helpers/renderGenerated.js';

useRenderCleanup();

const FILE = 'post.md';
const AT = { line: 3, column: 5 };

/** Fixture components. Transparent ones render only their children; `Block` marks its root as a block. */
const PASS = '<script>\n\tlet { children } = $props();\n</script>\n\n{@render children?.()}\n';
const BLOCK = '<script>\n\tlet { children } = $props();\n</script>\n\n<div data-block>{@render children?.()}</div>\n';
const PRE = '<script>\n\tlet { children } = $props();\n</script>\n\n<pre>{@render children?.()}</pre>\n';
const IMAGE = '<script>\n\tlet { src, alt } = $props();\n</script>\n\n<img {src} {alt} />\n';
/** Renders its props (other than children) as JSON text, then its children, inside a block. */
const ECHO =
	'<script>\n\tlet { children, ...rest } = $props();\n</script>\n\n<div data-block>{JSON.stringify(rest)}{@render children?.()}</div>\n';

function options(over: Partial<RenderOptions> = {}): RenderOptions {
	return { elements: DEFAULT_ELEMENTS, components: new Map(), allowedSchemes: DEFAULT_SCHEMES, urlProps: ['href', 'src'], metadata: {}, ...over };
}

function elements(map: Partial<Record<ElementKind, ElementTarget>>): Record<ElementKind, ElementTarget> {
	return { ...DEFAULT_ELEMENTS, ...map };
}

function doc(source: string): MarkdownDocument {
	return parseMarkdown(source, FILE, 1);
}

/** Parses `source`, applies `rules` and renders the result. */
function md(source: string, over: Partial<RenderOptions> = {}, rules: readonly LayoutRule[] = []): string {
	const parsed = doc(source);
	const limits = { headingLevels: { min: 2, max: 3 }, imports: parsed.script?.imports ?? [] };
	return renderSvelte(parsed, applyLayout(parsed.blocks, rules, FILE, limits), options(over), FILE);
}

/** Renders hand-built nodes, with an optional script, bypassing the parser. */
function nodes(list: LayoutNode[], over: Partial<RenderOptions> = {}, imports: ScriptImport[] = []): string {
	const script = imports.length === 0 ? null : { source: '', lang: null, imports };
	return renderSvelte({ script, style: null, blocks: [] }, list, options(over), FILE);
}

/** The markup after the two script elements. */
function markup(svelte: string): string {
	return svelte.slice(svelte.lastIndexOf('</script>\n') + '</script>\n'.length);
}

/** The import lines of the instance script. */
function imports(svelte: string): string[] {
	return svelte.split('\n').filter((line) => line.startsWith('\timport '));
}

function thrown(run: () => unknown): MarkdownError {
	try {
		run();
	} catch (error) {
		if (error instanceof MarkdownError) return error;
		throw error;
	}
	throw new Error('Expected a MarkdownError, but nothing was thrown.');
}

const paragraph = (children: Inline[]): LayoutNode => ({ kind: 'paragraph', children, line: 1, column: 1 });
const text = (value: string): Inline => ({ kind: 'text', value });
const component = (name: string, props: [string, PropValue][] = [], children: Inline[] | null = null): Block => ({
	kind: 'component',
	name,
	props: new Map(props),
	children,
	...AT
});
const str = (value: string): PropValue => ({ kind: 'string', value, ...AT });

type Element = DefaultTreeAdapterMap['element'];

/** The value of every `name` attribute in `html`, in document order. */
function attributes(html: string, name: string): string[] {
	const out: string[] = [];
	const walk = (node: DefaultTreeAdapterMap['node']): void => {
		if (!('tagName' in node)) return;
		const value = (node as Element).attrs.find((attr) => attr.name === name)?.value;
		if (value !== undefined) out.push(value);
		for (const child of (node as Element).childNodes) walk(child);
	};
	for (const child of parseFragment(html).childNodes) walk(child);
	return out;
}

/** Renders generated sources and checks each compiled with no warnings in runes mode. */
async function rendered(...sources: string[]): Promise<{ body: string; metadata: unknown }[]> {
	const results = await renderGenerated(sources);
	for (const result of results) {
		expect(result.warnings).toEqual([]);
		expect(result.runes).toBe(true);
	}
	return results;
}

describe('DEFAULT_ELEMENTS', () => {
	it('maps every kind to plain HTML', () => {
		expect(DEFAULT_ELEMENTS).toEqual({
			body: { tag: 'div' },
			lead: { tag: 'p' },
			group: { tag: 'section' },
			heading: { tag: 'h2' },
			paragraph: { tag: 'p' },
			list: { tag: 'ul' },
			listItem: { tag: 'li' },
			quote: { tag: 'blockquote' },
			codeBlock: { tag: 'pre' },
			rule: { tag: 'hr' },
			strong: { tag: 'strong' },
			em: { tag: 'em' },
			code: { tag: 'code' },
			link: { tag: 'a' },
			image: { tag: 'img' }
		});
	});

	it('is frozen, targets included', () => {
		expect(Object.isFrozen(DEFAULT_ELEMENTS)).toBe(true);
		for (const target of Object.values(DEFAULT_ELEMENTS)) expect(Object.isFrozen(target)).toBe(true);
	});
});

describe('allowedTags', () => {
	it('lets block kinds use their default tag or a group element', () => {
		for (const kind of ['body', 'lead', 'paragraph', 'quote', 'codeBlock'] as const) {
			const own = (DEFAULT_ELEMENTS[kind] as { tag: string }).tag;
			expect(allowedTags(kind)).toEqual(new Set([own, ...GROUP_ELEMENTS]));
		}
	});

	it('fixes inline kinds, list items, rules and images to their default tag', () => {
		for (const kind of ['listItem', 'rule', 'strong', 'em', 'code', 'link', 'image'] as const) {
			expect(allowedTags(kind)).toEqual(new Set([(DEFAULT_ELEMENTS[kind] as { tag: string }).tag]));
		}
	});

	it('returns null for kinds whose tag target is ignored', () => {
		for (const kind of ['heading', 'list', 'group'] as const) expect(allowedTags(kind)).toBeNull();
	});
});

describe('renderSvelte: output shape', () => {
	it('renders every block and inline kind with the default elements', () => {
		const source = [
			'## Hi *there*',
			'',
			'Text **b** `c` [l](/x) ![a](/i.png)',
			'',
			'- a',
			'- b',
			'',
			'1. c',
			'',
			'> q',
			'>',
			'> r',
			'',
			'```ts',
			'code',
			'```',
			'',
			'```',
			'```',
			'',
			'---',
			'',
			'### Deep'
		].join('\n');
		expect(md(source)).toBe(
			[
				'<svelte:options runes={true} />',
				'<script module lang="ts">',
				'\texport const metadata = {};',
				'</script>',
				'<script lang="ts">',
				'</script>',
				'<div><h2>{"Hi "}<em>{"there"}</em></h2>',
				'<p>{"Text "}<strong>{"b"}</strong>{" "}<code>{"c"}</code>{" "}<a href={"/x"}>{"l"}</a>{" "}<img src={"/i.png"} alt={"a"} /></p>',
				'<ul><li>{"a"}</li><li>{"b"}</li></ul>',
				'<ol><li>{"c"}</li></ol>',
				'<blockquote><p>{"q"}</p>',
				'<p>{"r"}</p></blockquote>',
				'<pre><code>{"code"}</code></pre>',
				'<pre><code>{""}</code></pre>',
				'<hr />',
				'<h3>{"Deep"}</h3></div>',
				''
			].join('\n')
		);
	});

	it('emits the metadata with safeJson, escaping what could end the script', () => {
		const out = md('a', { metadata: { t: '</script><!--', n: [1, true, null] } });
		expect(out.split('\n').slice(0, 4)).toEqual([
			'<svelte:options runes={true} />',
			'<script module lang="ts">',
			'\texport const metadata = {"t":"\\u003c/script\\u003e\\u003c!--","n":[1,true,null]};',
			'</script>'
		]);
	});

	it('rejects metadata that is not plain JSON data, naming the file', () => {
		expect(thrown(() => md('a', { metadata: { d: new Date(0) } }))).toMatchObject({ file: FILE, line: 1, column: 1 });
	});

	it('keeps the post script unchanged after the generated imports, and the style as written', () => {
		const source = "<script lang=\"ts\">\nimport Note from './Note.svelte';\n</script>\n\n<Note />\n\n<style>\n\tp { color: red; }\n</style>";
		const out = md(source, { elements: elements({ paragraph: { component: 'P', from: './p.js' } }) });
		expect(out).toContain('<script lang="ts">\n\nimport Note from \'./Note.svelte\';\n</script>\n');
		expect(out.endsWith('</div>\n<style>\n\tp { color: red; }\n</style>\n')).toBe(true);
	});

	it('puts generated imports first, sorted by local name, each once', () => {
		const source = "<script>\nimport X from './x.js';\n</script>\n\n**a** *b*\n\n**c**";
		const target = (component: string): ElementTarget => ({ component, from: `./${component}.js` });
		const out = md(source, { elements: elements({ strong: target('S'), em: target('E'), paragraph: target('P') }) });
		expect(out).toContain(
			'<script lang="ts">\n\timport Smr__em from "./E.js";\n\timport Smr__paragraph from "./P.js";\n\timport Smr__strong from "./S.js";\n\nimport X from \'./x.js\';\n</script>'
		);
	});

	it('inserts no whitespace between inline nodes', () => {
		expect(markup(md('a*b*`c`[d](/e)![f](/g)h'))).toBe(
			'<div><p>{"a"}<em>{"b"}</em><code>{"c"}</code><a href={"/e"}>{"d"}</a><img src={"/g"} alt={"f"} />{"h"}</p></div>\n'
		);
	});

	it('renders an empty document as an empty body', () => {
		expect(markup(md(''))).toBe('<div></div>\n');
	});
});

describe('renderSvelte: element components', () => {
	const all = (Object.keys(DEFAULT_ELEMENTS) as ElementKind[]).reduce(
		(map, kind) => ({ ...map, [kind]: { component: kind.toUpperCase(), from: `./${kind}.js` } }),
		{} as Record<ElementKind, ElementTarget>
	);

	it('passes the documented props and children to every kind', () => {
		const source = '## Hi *a*\n\nLead **b** `c` [l](/x) ![i](/i.png)\n\nText\n\n- a\n\n> q\n\n```ts\nx\n```\n\n```\ny\n```\n\n---';
		const out = md(source, { elements: all }, [leadParagraph(), wrapSections({ level: 2, element: 'article' })]);
		expect(markup(out)).toBe(
			[
				'<Smr__body><Smr__group element={"article"}><Smr__heading level={2}>{"Hi "}<Smr__em>{"a"}</Smr__em></Smr__heading>',
				'<Smr__lead>{"Lead "}<Smr__strong>{"b"}</Smr__strong>{" "}<Smr__code>{"c"}</Smr__code>{" "}<Smr__link href={"/x"}>{"l"}</Smr__link>{" "}<Smr__image src={"/i.png"} alt={"i"} /></Smr__lead>',
				'<Smr__paragraph>{"Text"}</Smr__paragraph>',
				'<Smr__list ordered={false}><Smr__listItem>{"a"}</Smr__listItem></Smr__list>',
				'<Smr__quote><Smr__paragraph>{"q"}</Smr__paragraph></Smr__quote>',
				'<Smr__codeBlock lang={"ts"}>{"x"}</Smr__codeBlock>',
				'<Smr__codeBlock lang={null}>{"y"}</Smr__codeBlock>',
				'<Smr__rule /></Smr__group></Smr__body>',
				''
			].join('\n')
		);
		expect(imports(out)).toEqual(
			(Object.keys(DEFAULT_ELEMENTS) as ElementKind[]).sort().map((kind) => `\timport Smr__${kind} from "./${kind}.js";`)
		);
	});

	it('imports a named export when one is given', () => {
		const out = md('a', { elements: elements({ paragraph: { component: 'P', from: './p.js', export: 'Para' } }) });
		expect(imports(out)).toEqual(['\timport { Para as Smr__paragraph } from "./p.js";']);
	});

	it('emits from with safeJson, as written', () => {
		const out = md('a', { elements: elements({ paragraph: { component: 'P', from: './a"b</script>.js' } }) });
		expect(imports(out)).toEqual(['\timport Smr__paragraph from "./a\\"b\\u003c/script\\u003e.js";']);
	});

	it('rejects an export name that is not an identifier', () => {
		const error = thrown(() =>
			md('a', { elements: elements({ paragraph: { component: 'P', from: './p.js', export: 'a } from "x"; //' } }) })
		);
		expect(error).toMatchObject({
			file: '<options>',
			line: 1,
			column: 1,
			message: 'Expected the export name for paragraph to match /^[A-Za-z_$][\\w$]*$/, but found "a } from \\"x\\"; //".'
		});
	});

	it('rejects a missing element target or a non-string from, as an options error', () => {
		const missing = { ...DEFAULT_ELEMENTS } as Partial<Record<ElementKind, ElementTarget>>;
		delete missing.strong;
		expect(thrown(() => md('a **b**', { elements: missing as Record<ElementKind, ElementTarget> }))).toMatchObject({
			file: '<options>',
			line: 1,
			column: 1,
			message: 'Expected elements.strong to be a { tag } or { component, from } target, but found undefined.'
		});
		const nulled = { ...DEFAULT_ELEMENTS, paragraph: null } as unknown as Record<ElementKind, ElementTarget>;
		expect(thrown(() => md('a', { elements: nulled }))).toMatchObject({
			message: 'Expected elements.paragraph to be a { tag } or { component, from } target, but found null.'
		});
		const none = undefined as unknown as Record<ElementKind, ElementTarget>;
		expect(thrown(() => md('a', { elements: none }))).toMatchObject({
			file: '<options>',
			message: 'Expected elements.paragraph to be a { tag } or { component, from } target, but found undefined.'
		});
		const fromless = elements({ paragraph: { component: 'P', from: 3 } as unknown as ElementTarget });
		expect(thrown(() => md('a', { elements: fromless }))).toMatchObject({
			file: '<options>',
			message: 'Expected elements.paragraph.from to be a string, but found number.'
		});
		const text_ = elements({ paragraph: 'p' as unknown as ElementTarget });
		expect(thrown(() => md('a', { elements: text_ }))).toMatchObject({
			message: 'Expected elements.paragraph to be a { tag } or { component, from } target, but found p.'
		});
	});

	it('imports only the element components that are used', () => {
		const out = md('a', { elements: all });
		expect(imports(out)).toEqual(['\timport Smr__body from "./body.js";', '\timport Smr__paragraph from "./paragraph.js";']);
	});

	it('imports nothing for links when a post has none (Components)', () => {
		const out = md('a', { elements: elements({ link: { component: 'L', from: './l.js' } }) });
		expect(out).not.toContain('Smr__link');
		expect(imports(out)).toEqual([]);
	});

	it('renders a lead with the lead target around its inline children, with no paragraph inside (Components)', () => {
		const out = md('a *b*\n\nc', { elements: elements({ paragraph: { component: 'P', from: './p.js' } }) }, [leadParagraph()]);
		expect(markup(out)).toBe('<div><p>{"a "}<em>{"b"}</em></p>\n<Smr__paragraph>{"c"}</Smr__paragraph></div>\n');
	});

	it('passes element to a group component (Components)', () => {
		const out = md('## a', { elements: elements({ group: { component: 'G', from: './g.js' } }) }, [wrapSections({ level: 2 })]);
		expect(markup(out)).toBe('<div><Smr__group element={"section"}><h2>{"a"}</h2></Smr__group></div>\n');
	});
});

describe('renderSvelte: tag targets', () => {
	it('ignores a tag target for heading, list and group (Components: h9 is ignored)', () => {
		const out = md('## a\n\n- b\n\n1. c', {
			elements: elements({ heading: { tag: 'h9' }, list: { tag: 'script' }, group: { tag: 'iframe' } })
		}, [wrapSections({ level: 2, element: 'aside' })]);
		expect(markup(out)).toBe('<div><aside><h2>{"a"}</h2>\n<ul><li>{"b"}</li></ul>\n<ol><li>{"c"}</li></ol></aside></div>\n');
	});

	it('uses another allowed tag for block kinds, and renders a code block tag around <code>', () => {
		const out = md('a\n\n> b\n\n```\nc\n```', {
			elements: elements({ body: { tag: 'article' }, paragraph: { tag: 'div' }, quote: { tag: 'aside' }, codeBlock: { tag: 'figure' } })
		});
		expect(markup(out)).toBe(
			'<article><div>{"a"}</div>\n<aside><div>{"b"}</div></aside>\n<figure><code>{"c"}</code></figure></article>\n'
		);
		expect(markup(md('a', { elements: elements({ lead: { tag: 'header' } }) }, [leadParagraph()]))).toBe(
			'<div><header>{"a"}</header></div>\n'
		);
	});

	it.each([
		['paragraph', 'script'],
		['body', 'iframe'],
		['quote', 'span'],
		['strong', 'section'],
		['listItem', 'div'],
		['rule', 'div'],
		['image', 'div'],
		['link', 'span'],
		['code', 'kbd'],
		['em', 'i'],
		['lead', 'style']
	] as const)('rejects %s as <%s>', (kind, tag) => {
		const source = '## h\n\na **b** *c* `d` [e](/f) ![g](/h)\n\n- i\n\n> j\n\n---';
		const error = thrown(() => md(source, { elements: elements({ [kind]: { tag } }) }, [leadParagraph()]));
		const allowed = [...(allowedTags(kind) as Set<string>)].join(', ');
		expect(error).toMatchObject({
			file: '<options>',
			line: 1,
			column: 1,
			message: `Expected the tag for ${kind} to be one of ${allowed}, but found "${tag}".`
		});
	});

	it('rejects a group node whose element is not allowed, at the group', () => {
		const group: LayoutNode = { kind: 'group', element: 'script', children: [], ...AT };
		expect(thrown(() => nodes([group]))).toMatchObject({
			file: FILE,
			...AT,
			message: `Expected a group element from ${[...GROUP_ELEMENTS].join(', ')}, but found "script".`
		});
	});

	it('rejects a heading level outside 1 to 6, at the heading', () => {
		for (const level of [0, 7, 2.5]) {
			const heading = { kind: 'heading', level, children: [text('a')], ...AT } as unknown as LayoutNode;
			expect(thrown(() => nodes([heading]))).toMatchObject({
				...AT,
				message: `Expected a heading level from 1 to 6, but found ${level}.`
			});
		}
		const h1 = { kind: 'heading', level: 1, children: [text('a')], ...AT } as LayoutNode;
		const h6 = { kind: 'heading', level: 6, children: [text('a')], ...AT } as unknown as LayoutNode;
		expect(markup(nodes([h1, h6]))).toBe('<div><h1>{"a"}</h1>\n<h6>{"a"}</h6></div>\n');
	});
});

describe('renderSvelte: post components', () => {
	const NOTE = new Map([['Note', { from: './Note.svelte' }]]);

	it('renders props with safeJson and identifiers by name, and children inline', () => {
		const source = "<script>\nimport icon from './i.js';\n</script>\n\n<Note a=\"x\" b={2} c={true} d e={icon}>hi *there*</Note>\n\n<Note />";
		expect(markup(md(source, { components: NOTE }))).toBe(
			'<div><Smr__c_Note a={"x"} b={2} c={true} d={true} e={icon}>{"hi "}<em>{"there"}</em></Smr__c_Note>\n<Smr__c_Note /></div>\n'
		);
	});

	it('imports a mapped component used 3 times once (Components)', () => {
		const out = md('<Note />\n\n<Note />\n\n<Note>a</Note>', { components: NOTE });
		expect(imports(out)).toEqual(['\timport Smr__c_Note from "./Note.svelte";']);
	});

	it('rejects a mapped export name that is not an identifier, naming the components entry', () => {
		const components = new Map([['Note', { from: './lib.js', export: '1x' }]]);
		expect(thrown(() => md('<Note />', { components }))).toMatchObject({
			file: '<options>',
			message: 'Expected the export name for components.Note to match /^[A-Za-z_$][\\w$]*$/, but found "1x".'
		});
	});

	it('renders an alias with its named export (Components)', () => {
		const out = md('<Note />', { components: new Map([['Note', { from: './lib.js', export: 'Callout' }]]) });
		expect(imports(out)).toEqual(['\timport { Callout as Smr__c_Note } from "./lib.js";']);
		expect(markup(out)).toBe('<div><Smr__c_Note /></div>\n');
	});

	it('resolves a tag to a script import before the components map', () => {
		const out = md("<script>\nimport Note from './Mine.svelte';\n</script>\n\n<Note />", { components: new Map() });
		expect(markup(out)).toBe('<div><Note /></div>\n');
		expect(imports(out)).toEqual([]);
	});

	it('throws for an unknown tag, naming the tag, at its line (Components)', () => {
		expect(thrown(() => md('a\n\n<Mystery x="1" />'))).toMatchObject({
			file: FILE,
			line: 3,
			column: 1,
			message: 'Expected <Mystery> to be imported in the <script> or listed in components.'
		});
	});

	it('rejects a component name or prop name that does not match the parser rules', () => {
		const components = new Map([['note', { from: './n.js' }]]);
		expect(thrown(() => nodes([component('note')], { components }))).toMatchObject({
			...AT,
			message: 'Expected a component name matching /^[A-Z][A-Za-z0-9_]*$/, but found "note".'
		});
		for (const prop of ['a b', 'children', '__proto__']) {
			expect(thrown(() => nodes([component('Note', [[prop, str('x')]])], { components: NOTE }))).toMatchObject({
				...AT,
				message: `Expected a prop name matching /^[A-Za-z_$][\\w$]*$/ other than children, __proto__, constructor or prototype, but found ${JSON.stringify(prop)}.`
			});
		}
	});

	it('rejects an identifier prop that names no script import, at the value', () => {
		const at = { line: 9, column: 2 };
		const prop: PropValue = { kind: 'identifier', name: 'nope', ...at };
		const local: ScriptImport = { local: 'yes', imported: 'default', from: './y.js' };
		expect(thrown(() => nodes([component('Note', [['a', prop]])], { components: NOTE }, [local]))).toMatchObject({
			...at,
			message: 'Expected "nope" to be imported in the <script>.'
		});
		const ok: PropValue = { kind: 'identifier', name: 'yes', ...at };
		const other: ScriptImport = { local: 'other', imported: 'default', from: './o.js' };
		expect(markup(nodes([component('Note', [['a', ok]])], { components: NOTE }, [other, local]))).toBe(
			'<div><Smr__c_Note a={yes} /></div>\n'
		);
	});
});

describe('renderSvelte: collisions', () => {
	it('renders a post import of a mapped component from the same source once', () => {
		const out = md("<script>\nimport Takeaway from './T.svelte';\n</script>\n\n<Takeaway />", {
			components: new Map([['Takeaway', { from: './T.svelte' }]])
		});
		expect(out.match(/import /g)).toHaveLength(1);
		expect(markup(out)).toBe('<div><Takeaway /></div>\n');
	});

	it('accepts a named post import that matches the mapped export', () => {
		const out = md("<script>\nimport { Take as Takeaway } from './T.js';\n</script>\n\n<Takeaway />", {
			components: new Map([['Takeaway', { from: './T.js', export: 'Take' }]])
		});
		expect(markup(out)).toBe('<div><Takeaway /></div>\n');
	});

	it.each([
		['another module', "import Takeaway from './Other.svelte';", { from: './T.svelte' }],
		['another export', "import { Other as Takeaway } from './T.svelte';", { from: './T.svelte' }],
		['default against a named export', "import Takeaway from './T.svelte';", { from: './T.svelte', export: 'Take' }]
	])('throws when the post binds the local to %s', (_, line, mapped) => {
		const source = `<script>\n${line}\n</script>\n\n<Takeaway />`;
		expect(thrown(() => md(source, { components: new Map([['Takeaway', mapped]]) }))).toMatchObject({
			file: FILE,
			line: 5,
			column: 1,
			message: 'Expected <Takeaway> to have one source, but the post imports it and components maps it to another.'
		});
	});

	it('reports a reserved import at its first use: a component or an identifier prop, at any depth', () => {
		const local: ScriptImport = { local: 'Smr__X', imported: 'default', from: './x.js' };
		const at = (line: number) => ({ line, column: 2 });
		const tagged: Block = { ...component('Smr__X'), ...at(4) };
		const ident: PropValue = { kind: 'identifier', name: 'Smr__X', ...at(6) };
		// A hand-built string prop with a stray `name` is not a use: only identifier props are.
		const stray = { kind: 'string', value: 'x', name: 'Smr__X', ...at(9) } as PropValue;
		const other: Block = { ...component('Note', [['a', stray], ['b', { kind: 'identifier', name: 'y', ...at(9) }]]), ...at(8) };
		const user: Block = { ...component('Note', [['a', ident]]), ...at(5) };
		const group = (children: LayoutNode[]): LayoutNode => ({ kind: 'group', element: 'div', children, ...at(7) });
		const quote = (children: Block[]): LayoutNode => ({ kind: 'quote', children, ...at(7) });
		const lead: LayoutNode = { kind: 'lead', block: paragraph([text('a')]) as Block & { kind: 'paragraph' }, ...at(3) };
		const cases: [LayoutNode[], number][] = [
			[[paragraph([text('a')]), tagged], 4],
			[[lead, other, user], 6],
			[[group([other]), group([paragraph([text('a')]), group([tagged])])], 4],
			[[quote([other, user])], 6],
			[[lead, other], 1]
		];
		for (const [list, line] of cases) {
			expect(thrown(() => nodes(list, {}, [local]))).toMatchObject({
				line,
				column: line === 1 ? 1 : 2,
				message: 'Expected no import named "Smr__X": the Smr__ prefix is reserved for generated code.'
			});
		}
	});

	it('throws for a post import whose local starts with Smr__', () => {
		const local: ScriptImport = { local: 'Smr__paragraph', imported: 'default', from: './p.js' };
		expect(thrown(() => nodes([paragraph([text('a')])], {}, [local]))).toMatchObject({
			file: FILE,
			line: 1,
			column: 1,
			message: 'Expected no import named "Smr__paragraph": the Smr__ prefix is reserved for generated code.'
		});
	});
});

describe('renderSvelte: URLs (Review Focus 3)', () => {
	const NOTE = new Map([['Note', { from: './Note.svelte' }]]);
	const link = (href: string): Inline => ({ kind: 'link', href, children: [text('a')], ...AT });
	const image = (src: string): Inline => ({ kind: 'image', src, alt: 'a', ...AT });

	it.each(UNSAFE_URLS)('rejects %j as a link href, image src and href or src prop, at its position', (url) => {
		for (const node of [paragraph([text('x '), link(url)]), paragraph([image(url)])]) {
			expect(thrown(() => nodes([node]))).toMatchObject({ file: FILE, ...AT });
		}
		for (const name of ['href', 'src']) {
			expect(thrown(() => nodes([component('Note', [[name, str(url)]])], { components: NOTE }))).toMatchObject({
				file: FILE,
				...AT
			});
		}
	});

	it('allows https, relative forms, and mailto for links and href props only', () => {
		for (const url of ['https://x.dev', '/x', './x', '#a', '?q', 'a/b']) {
			expect(() => nodes([paragraph([link(url), image(url)]), component('Note', [['href', str(url)], ['src', str(url)]])], { components: NOTE })).not.toThrow();
		}
		expect(() => nodes([paragraph([link('mailto:a@b.c')]), component('Note', [['href', str('mailto:a@b.c')]])], { components: NOTE })).not.toThrow();
		expect(() => nodes([paragraph([image('mailto:a@b.c')])])).toThrow(MarkdownError);
		expect(() => nodes([component('Note', [['src', str('mailto:a@b.c')]])], { components: NOTE })).toThrow(MarkdownError);
	});

	it('uses the given schemes, not the defaults', () => {
		const allowedSchemes = { link: ['ftp'], image: ['data'] };
		expect(() => nodes([paragraph([link('ftp://x'), image('data:x')])], { allowedSchemes })).not.toThrow();
		expect(() => nodes([paragraph([link('https://x')])], { allowedSchemes })).toThrow(MarkdownError);
		expect(() => nodes([paragraph([image('ftp://x')])], { allowedSchemes })).toThrow(MarkdownError);
		expect(() => nodes([component('Note', [['href', str('ftp://x')], ['src', str('data:x')]])], { allowedSchemes, components: NOTE })).not.toThrow();
		expect(() => nodes([component('Note', [['src', str('ftp://x')]])], { allowedSchemes, components: NOTE })).toThrow(MarkdownError);
	});

	it('checks URLs at render time, so nodes from layout rules are covered', () => {
		const rule: LayoutRule = () => [paragraph([link('javascript:x')])];
		expect(thrown(() => md('a', {}, [rule]))).toMatchObject({ file: FILE, ...AT });
	});

	it('rejects an identifier href or src prop at the value, and renders numbers and booleans', () => {
		const local: ScriptImport = { local: 'x', imported: 'default', from: './x.js' };
		for (const name of ['href', 'src']) {
			const prop: PropValue = { kind: 'identifier', name: 'x', ...AT };
			expect(thrown(() => nodes([component('Note', [[name, prop]])], { components: NOTE }, [local]))).toMatchObject({
				...AT,
				message: `Expected a string for "${name}": a URL prop can not be checked when it is an identifier.`
			});
			const number: PropValue = { kind: 'number', value: 1, ...AT };
			const boolean: PropValue = { kind: 'boolean', value: true, ...AT };
			expect(markup(nodes([component('Note', [[name, number]]), component('Note', [[name, boolean]])], { components: NOTE }))).toBe(
				`<div><Smr__c_Note ${name}={1} />\n<Smr__c_Note ${name}={true} /></div>\n`
			);
		}
	});

	it('rejects a non-string URL in a hand-built link, image or URL prop, at its position', () => {
		const bad = [1, null, undefined, { toString: () => '/x' }];
		for (const value of bad) {
			const message = `Expected a string URL, but found ${typeof value}.`;
			const linkNode = { kind: 'link', href: value, children: [text('a')], ...AT } as unknown as Inline;
			const imageNode = { kind: 'image', src: value, alt: 'a', ...AT } as unknown as Inline;
			expect(thrown(() => nodes([paragraph([linkNode])]))).toMatchObject({ file: FILE, ...AT, message });
			expect(thrown(() => nodes([paragraph([imageNode])]))).toMatchObject({ file: FILE, ...AT, message });
			for (const name of ['href', 'src']) {
				const prop = { kind: 'string', value, ...AT } as unknown as PropValue;
				expect(thrown(() => nodes([component('Note', [[name, prop]])], { components: NOTE }))).toMatchObject({ ...AT, message });
			}
		}
	});

	it('checks only the props named in urlProps: src against image schemes, any other name against link schemes', () => {
		const urlProps = ['poster', 'src'];
		const at = (name: string, url: string) => thrown(() => nodes([component('Note', [[name, str(url)]])], { components: NOTE, urlProps }));
		expect(at('poster', 'javascript:x')).toMatchObject({ file: FILE, ...AT });
		expect(() => nodes([component('Note', [['poster', str('mailto:a@b.c')]])], { components: NOTE, urlProps })).not.toThrow();
		expect(at('src', 'mailto:a@b.c')).toMatchObject({ file: FILE, ...AT });
		expect(() => nodes([component('Note', [['href', str('javascript:x')]])], { components: NOTE, urlProps })).not.toThrow();
		expect(() => nodes([component('Note', [['src', str('javascript:x')]])], { components: NOTE, urlProps: [] })).not.toThrow();
		const local: ScriptImport = { local: 'x', imported: 'default', from: './x.js' };
		const identifier: PropValue = { kind: 'identifier', name: 'x', ...AT };
		expect(thrown(() => nodes([component('Note', [['poster', identifier]])], { components: NOTE, urlProps }, [local]))).toMatchObject({
			...AT,
			message: 'Expected a string for "poster": a URL prop can not be checked when it is an identifier.'
		});
		expect(markup(nodes([component('Note', [['href', identifier]])], { components: NOTE, urlProps }, [local]))).toBe(
			'<div><Smr__c_Note href={x} /></div>\n'
		);
	});

	it('round-trips a URL holding ", { and }', async () => {
		const url = '/p?a="1"&b={2}}';
		const source = md(`[a](${url}) ![b](${url})`);
		const [result] = await rendered(source);
		expect(attributes(result?.body as string, 'href')).toEqual([url]);
		expect(attributes(result?.body as string, 'src')).toEqual([url]);
	});
});

describe('renderSvelte: every allowed tag compiles', () => {
	it('compiles every (kind, allowed tag) pair and every group element with zero warnings', async () => {
		const source = '## h\n\nlead **b** *c* `d` [e](/f) ![g](/h)\n\ntext\n\n- i\n\n> j\n\n```\nk\n```\n\n---';
		const sources: string[] = [];
		for (const kind of Object.keys(DEFAULT_ELEMENTS) as ElementKind[]) {
			for (const tag of allowedTags(kind) ?? []) {
				sources.push(md(source, { elements: elements({ [kind]: { tag } }) }, [leadParagraph(), wrapSections({ level: 2 })]));
			}
		}
		for (const element of GROUP_ELEMENTS) {
			sources.push(md(source, {}, [leadParagraph(), wrapSections({ level: 2, element })]));
		}
		// Five block kinds take their own tag or a group element (body's own div is one), seven kinds one tag each.
		expect(sources).toHaveLength(5 * (GROUP_ELEMENTS.size + 1) - 1 + 7 + GROUP_ELEMENTS.size);
		await rendered(...sources);
	});
});

describe('renderSvelte: rendered (Review Focus 2)', () => {
	const SPECIAL = [
		"Text {x} } \\<div> &copy; &amp; \\</script> \\\\ \\` ' \" end.",
		'',
		'x` {y} `z a`` b`c ``d `<div> &copy; </script> \\`',
		'',
		'[link {x} \\<div> &copy;](/p?a=1&b={2}) and ![alt {x} &copy; \\<b> \\\\](/i.png)',
		'',
		'```js',
		'{x} } <div> &copy; </script> \\ `',
		'  two  spaces  ',
		'```',
		'',
		"<Note title='say \"hi\" {x} } &copy; </script>'>Child {x} \\<div> &copy;</Note>"
	].join('\n');
	const TITLE = 'say "hi" {x} } &copy; </script>';
	const EXPECTED = [
		"Text {x} } <div> &copy; &amp; </script> \\ ` ' \" end.",
		'x {y} z a b`c d <div> &copy; </script> \\',
		'link {x} <div> &copy; and alt {x} &copy; <b> \\',
		'{x} } <div> &copy; </script> \\ `\n  two  spaces  ',
		`${JSON.stringify({ title: TITLE })}Child {x} <div> &copy;`
	];
	const METADATA = { title: '</script> <!-- { } ` \u2028 \u2029 & end', list: ['<', '>', '{x}'], n: 1 };

	it('renders the text exactly with the default elements and with code, codeBlock and paragraph mapped', async () => {
		const components = new Map([['Note', { from: await fixture('Echo', ECHO) }]]);
		const plain = md(SPECIAL, { components, metadata: METADATA });
		const mapped = md(SPECIAL, {
			components,
			metadata: METADATA,
			elements: elements({
				code: { component: 'Pass', from: await fixture('Pass', PASS) },
				codeBlock: { component: 'Pre', from: await fixture('Pre', PRE) },
				paragraph: { component: 'Block', from: await fixture('Block', BLOCK) }
			})
		});
		for (const source of [plain, mapped]) expect(source).not.toContain('{@html');
		const results = await rendered(plain, mapped);
		for (const result of results) {
			expect(blockTexts(result.body)).toEqual(EXPECTED);
			expect(result.metadata).toEqual(METADATA);
			expect(attributes(result.body, 'href')).toEqual(['/p?a=1&b={2}']);
		}
	});

	it('renders every element kind mapped to fixture components, with the same text', async () => {
		const block = { component: 'Block', from: await fixture('Block', BLOCK) };
		const pass = { component: 'Pass', from: await fixture('Pass', PASS) };
		const source = '## a *b*\n\nlead **c** `d` [e](/f) ![g](/h)\n\ntext\n\n- i\n- j\n\n> k\n\n```\n l \n```\n\n---\n\n<Note>m</Note>';
		const rules = [leadParagraph(), wrapSections({ level: 2 })];
		const components = new Map([['Note', block]]);
		const plain = md(source, { components }, rules);
		const mapped = md(source, {
			components,
			elements: {
				body: pass,
				lead: block,
				group: pass,
				heading: block,
				paragraph: block,
				list: pass,
				listItem: block,
				quote: block,
				codeBlock: { component: 'Pre', from: await fixture('Pre', PRE) },
				rule: pass,
				strong: pass,
				em: pass,
				code: pass,
				link: pass,
				image: { component: 'Image', from: await fixture('Image', IMAGE) }
			}
		}, rules);
		const results = await rendered(plain, mapped);
		for (const result of results) expect(blockTexts(result.body)).toEqual(['a b', 'lead c d e g', 'text', 'i', 'j', 'k', ' l ', 'm']);
	});

	it('passes the documented props to element components', async () => {
		const echo = { component: 'Echo', from: await fixture('Echo', ECHO) };
		const source = '## a\n\n- b\n\n1. c\n\n```ts\nd\n```\n\n[e](/f)';
		const out = md(source, { elements: elements({ heading: echo, list: echo, codeBlock: echo, group: echo }) }, [
			wrapSections({ level: 2, element: 'aside' })
		]);
		const [result] = await rendered(out);
		expect(blockTexts(result?.body as string)).toEqual([
			'{"element":"aside"}{"level":2}a {"ordered":false}b {"ordered":true}c {"lang":"ts"}d e'
		]);
	});

	it('renders an alias with a differently named export (Components)', async () => {
		const callout = await fixture('Callout', BLOCK);
		const lib = await fixture('Lib', `<svelte:options runes={true} />\n<script module>\n\texport { default as Callout } from ${JSON.stringify(callout.replace(/^\.\.\/fixtures\//, '../'))};\n</script>\n`);
		const [result] = await rendered(md('<Note>a</Note>', { components: new Map([['Note', { from: lib, export: 'Callout' }]]) }));
		expect(blockTexts(result?.body as string)).toEqual(['a']);
	});

	it('renders a post import of a mapped component once', async () => {
		const from = await fixture('Block', BLOCK);
		const source = `<script>\nimport Takeaway from ${JSON.stringify(from)};\n</script>\n\n<Takeaway>a</Takeaway>`;
		const [result] = await rendered(md(source, { components: new Map([['Takeaway', { from }]]) }));
		expect(blockTexts(result?.body as string)).toEqual(['a']);
	});
});
