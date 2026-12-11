/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ElementKind, ElementTarget, RenderOptions } from '../entities/elements.js';
import type { LayoutNode } from '../entities/layout.js';
import { MarkdownError } from '../entities/MarkdownError.js';
import type { Block, Inline, MarkdownDocument, Pos, PropValue, ScriptImport } from '../entities/tree.js';
import { COMPONENT, PROP, RESERVED_PROPS } from './component.js';
import { allowedTags } from './elements.js';
import { GROUP_ELEMENTS } from './layout.js';
import { safeJson } from './safeJson.js';
import { checkUrl } from './url.js';

/** The prefix of every generated local name; posts may not import a name that starts with it. */
const PREFIX = 'Smr__';
/** Component props checked as URLs, and which scheme list each is checked against. */
const URL_PROPS: ReadonlyMap<string, 'link' | 'image'> = new Map([
	['href', 'link'],
	['src', 'image']
]);

/** The render state: the generated imports by local name, each with its import line. */
type Context = { file: string; options: RenderOptions; imports: readonly ScriptImport[]; used: Map<string, string> };
type Attributes = [name: string, value: string][];

function fail(c: Context, pos: Pos, message: string): never {
	throw new MarkdownError(c.file, pos.line, pos.column, message);
}

function failOptions(message: string): never {
	throw new MarkdownError('<options>', 1, 1, message);
}

function json(c: Context, value: unknown): string {
	return safeJson(value, c.file);
}

/** A tag with `name={value}` attributes; `inner === null` makes it self-closing. */
function tag(name: string, attributes: Attributes, inner: string | null): string {
	const list = attributes.map(([key, value]) => ` ${key}={${value}}`).join('');
	return inner === null ? `<${name}${list} />` : `<${name}${list}>${inner}</${name}>`;
}

/** Records the import of `local` and returns it. `what` names the option, for the error message. */
function use(c: Context, local: string, from: string, exported: string | undefined, what: string): string {
	let binding = local;
	if (exported !== undefined) {
		if (!PROP.test(exported)) {
			failOptions(`Expected the export name for ${what} to match ${PROP}, but found ${JSON.stringify(exported)}.`);
		}
		binding = `{ ${exported} as ${local} }`;
	}
	// Setting it again on a later use writes the same line, so each local is imported once.
	c.used.set(local, `import ${binding} from ${json(c, from)};`);
	return local;
}

/** The tag of a `{ tag }` target, which must be one `allowedTags` lists for the kind. */
function allowed(kind: ElementKind, name: string): string {
	const tags = allowedTags(kind) as ReadonlySet<string>;
	if (!tags.has(name)) {
		failOptions(`Expected the tag for ${kind} to be one of ${[...tags].join(', ')}, but found ${JSON.stringify(name)}.`);
	}
	return name;
}

/**
 * One element of `kind`: its component with `props`, or its tag with `attributes`. `fixed` is the tag for kinds
 * that ignore their tag target.
 */
function element(
	c: Context,
	kind: ElementKind,
	fixed: string | null,
	attributes: Attributes,
	props: Attributes,
	inner: string | null
): string {
	// A hand-built options object may lack a target or hold a non-string `from`; types alone do not stop that.
	const target = c.options.elements?.[kind] as ElementTarget | null | undefined;
	if (typeof target !== 'object' || target === null) {
		failOptions(`Expected elements.${kind} to be a { tag } or { component, from } target, but found ${String(target)}.`);
	}
	if ('component' in target) {
		if (typeof target.from !== 'string') failOptions(`Expected elements.${kind}.from to be a string, but found ${typeof target.from}.`);
		return tag(use(c, PREFIX + kind, target.from, target.export, kind), props, inner);
	}
	return tag(fixed ?? allowed(kind, target.tag), attributes, inner);
}

/** Checks a URL from a node or prop at `at`, which a hand-built tree may hold as something other than a string. */
function url(c: Context, value: unknown, schemes: readonly string[], at: Pos): void {
	if (typeof value !== 'string') fail(c, at, `Expected a string URL, but found ${typeof value}.`);
	checkUrl(value, schemes, c.file, at.line, at.column);
}

function text(c: Context, value: string): string {
	return `{${json(c, value)}}`;
}

function inlines(c: Context, nodes: readonly Inline[]): string {
	return nodes.map((node) => inline(c, node)).join('');
}

function inline(c: Context, node: Inline): string {
	switch (node.kind) {
		case 'text':
			return text(c, node.value);
		case 'code':
			return element(c, 'code', null, [], [], text(c, node.value));
		case 'strong':
		case 'em':
			return element(c, node.kind, null, [], [], inlines(c, node.children));
		case 'link': {
			url(c, node.href, c.options.allowedSchemes.link, node);
			const href: Attributes = [['href', json(c, node.href)]];
			return element(c, 'link', null, href, href, inlines(c, node.children));
		}
		case 'image': {
			url(c, node.src, c.options.allowedSchemes.image, node);
			const image: Attributes = [
				['src', json(c, node.src)],
				['alt', json(c, node.alt)]
			];
			return element(c, 'image', null, image, image, null);
		}
	}
}

/** The local a post component renders as: its script import first, then its `components` entry. */
function resolve(c: Context, node: Block & { kind: 'component' }): string {
	const { name } = node;
	const mapped = c.options.components.get(name);
	const imported = c.imports.find((binding) => binding.local === name);
	if (imported !== undefined) {
		if (mapped !== undefined && (mapped.from !== imported.from || (mapped.export ?? 'default') !== imported.imported)) {
			fail(c, node, `Expected <${name}> to have one source, but the post imports it and components maps it to another.`);
		}
		return name;
	}
	if (mapped === undefined) fail(c, node, `Expected <${name}> to be imported in the <script> or listed in components.`);
	return use(c, `${PREFIX}c_${name}`, mapped.from, mapped.export, `components.${name}`);
}

function propValue(c: Context, at: Pos, name: string, value: PropValue): string {
	if (RESERVED_PROPS.has(name) || !PROP.test(name)) {
		fail(
			c,
			at,
			`Expected a prop name matching ${PROP} other than children, __proto__, constructor or prototype, but found ${JSON.stringify(name)}.`
		);
	}
	const schemes = URL_PROPS.get(name);
	if (schemes !== undefined) {
		if (value.kind === 'identifier') {
			fail(c, value, `Expected a string for "${name}": a URL prop can not be checked when it is an identifier.`);
		}
		if (value.kind === 'string') url(c, value.value, c.options.allowedSchemes[schemes], value);
	}
	if (value.kind !== 'identifier') return json(c, value.value);
	if (!c.imports.some((binding) => binding.local === value.name)) {
		fail(c, value, `Expected "${value.name}" to be imported in the <script>.`);
	}
	return value.name;
}

function component(c: Context, node: Block & { kind: 'component' }): string {
	if (!COMPONENT.test(node.name)) {
		fail(c, node, `Expected a component name matching ${COMPONENT}, but found ${JSON.stringify(node.name)}.`);
	}
	const local = resolve(c, node);
	const props: Attributes = [...node.props].map(([name, value]) => [name, propValue(c, node, name, value)]);
	return tag(local, props, node.children === null ? null : inlines(c, node.children));
}

function block(c: Context, node: Block): string {
	switch (node.kind) {
		case 'heading': {
			const { level } = node;
			if (!Number.isInteger(level) || level < 1 || level > 6) {
				fail(c, node, `Expected a heading level from 1 to 6, but found ${level}.`);
			}
			return element(c, 'heading', `h${level}`, [], [['level', json(c, level)]], inlines(c, node.children));
		}
		case 'paragraph':
			return element(c, 'paragraph', null, [], [], inlines(c, node.children));
		case 'list': {
			const items = node.items.map((item) => element(c, 'listItem', null, [], [], inlines(c, item))).join('');
			return element(c, 'list', node.ordered ? 'ol' : 'ul', [], [['ordered', json(c, node.ordered)]], items);
		}
		case 'quote':
			return element(c, 'quote', null, [], [], layoutNodes(c, node.children));
		case 'codeBlock': {
			const code = text(c, node.value);
			const inner = 'component' in c.options.elements.codeBlock ? code : `<code>${code}</code>`;
			return element(c, 'codeBlock', null, [], [['lang', json(c, node.lang)]], inner);
		}
		case 'rule':
			return element(c, 'rule', null, [], [], null);
		case 'component':
			return component(c, node);
	}
}

function layoutNode(c: Context, node: LayoutNode): string {
	if (node.kind === 'group') {
		if (!GROUP_ELEMENTS.has(node.element)) {
			fail(c, node, `Expected a group element from ${[...GROUP_ELEMENTS].join(', ')}, but found ${JSON.stringify(node.element)}.`);
		}
		return element(c, 'group', node.element, [], [['element', json(c, node.element)]], layoutNodes(c, node.children));
	}
	if (node.kind === 'lead') return element(c, 'lead', null, [], [], inlines(c, node.block.children));
	return block(c, node);
}

/**
 * Where `local` is first used: a component of that name, or an identifier prop naming it, at any depth. A script
 * import carries no position, so this is the closest place to report a reserved import name; `null` when unused.
 */
function firstUse(nodes: readonly LayoutNode[], local: string): Pos | null {
	for (const node of nodes) {
		let found: Pos | null = null;
		if (node.kind === 'group' || node.kind === 'quote') {
			found = firstUse(node.children, local);
		} else if (node.kind === 'component') {
			const prop = [...node.props.values()].find((value) => value.kind === 'identifier' && value.name === local);
			found = node.name === local ? node : (prop ?? null);
		}
		if (found !== null) return found;
	}
	return null;
}

function layoutNodes(c: Context, nodes: readonly LayoutNode[]): string {
	return nodes.map((node) => layoutNode(c, node)).join('\n');
}

/**
 * Renders a parsed document and its laid-out nodes as Svelte 5 source: a module script exporting `metadata`, one
 * TypeScript instance script with the generated imports (sorted, each once) before the post's own script, the
 * markup inside the `body` element, then the post's `<style>` unchanged. Text and prop values are emitted as
 * `safeJson` expressions, never as markup. URLs, tags, names and identifiers are checked here, so nodes made by
 * layout rules are covered too. Throws a `MarkdownError` (file `"<options>"` for a bad option) on the first problem.
 */
export function renderSvelte(doc: MarkdownDocument, nodes: LayoutNode[], options: RenderOptions, file: string): string {
	const imports = doc.script?.imports ?? [];
	const reserved = imports.find((binding) => binding.local.startsWith(PREFIX));
	if (reserved !== undefined) {
		const at = firstUse(nodes, reserved.local) ?? { line: 1, column: 1 };
		throw new MarkdownError(
			file,
			at.line,
			at.column,
			`Expected no import named "${reserved.local}": the ${PREFIX} prefix is reserved for generated code.`
		);
	}
	const c: Context = { file, options, imports, used: new Map() };
	const metadata = safeJson(options.metadata, file);
	const body = element(c, 'body', null, [], [], layoutNodes(c, nodes));
	const lines = [...c.used.keys()].sort().map((local) => `\t${c.used.get(local) as string}\n`);
	return [
		'<svelte:options runes={true} />\n',
		'<script module lang="ts">\n',
		`\texport const metadata = ${metadata};\n`,
		'</script>\n',
		'<script lang="ts">\n',
		...lines,
		doc.script?.source ?? '',
		'</script>\n',
		`${body}\n`,
		doc.style === null ? '' : `<style>${doc.style}</style>\n`
	].join('');
}
