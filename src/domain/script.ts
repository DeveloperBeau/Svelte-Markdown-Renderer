/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { parse } from 'svelte/compiler';
import { MarkdownError } from '../entities/MarkdownError.js';
import type { ScriptImport } from '../entities/tree.js';

/** A `<script>` element split into its language and the content between the tags. */
export type ScriptParts = { lang: 'ts' | null; content: string; contentOffset: number };

type Node = { type: string; start: number; [key: string]: unknown };
type Specifier = Node & {
	local: { name: string; start: number };
	imported?: { name?: string; value?: string };
	importKind?: string;
};
type Declaration = Node & { importKind: string; specifiers: Specifier[]; source: Node & { value: string } };

const OPEN = '<script';
const CLOSE = '</script>';
const NAME_CHAR = /[^\s=>/"']/;
const SPACE = /\s/;
const SEGMENT = /^[a-z0-9~-][a-z0-9._~-]*$/;
const ALIAS = /^[#$][^/]/;

/** Node built-ins with names an npm package could also have. `module.builtinModules` is checked by the tests. */
const BUILTINS = new Set([
	'assert',
	'async_hooks',
	'buffer',
	'child_process',
	'cluster',
	'console',
	'constants',
	'crypto',
	'dgram',
	'diagnostics_channel',
	'dns',
	'domain',
	'events',
	'fs',
	'http',
	'http2',
	'https',
	'inspector',
	'module',
	'net',
	'os',
	'path',
	'perf_hooks',
	'process',
	'punycode',
	'querystring',
	'readline',
	'repl',
	'stream',
	'string_decoder',
	'sys',
	'timers',
	'tls',
	'trace_events',
	'tty',
	'url',
	'util',
	'v8',
	'vm',
	'wasi',
	'worker_threads',
	'zlib'
]);

/** Maps an offset in a `<script>` element that starts at column 1 of `line` to a thrown `MarkdownError`. */
function failAt(element: string, offset: number, file: string, line: number, message: string): never {
	const before = element.slice(0, offset).split('\n');
	throw new MarkdownError(file, line + before.length - 1, (before.at(-1) as string).length + 1, message);
}

/**
 * Reads the open tag of a `<script>` element. The only attribute allowed is `lang="ts"` (either quote),
 * and whitespace, including line breaks, may separate it from the tag name and the closing `>`.
 */
export function scriptParts(element: string, file: string, line: number): ScriptParts {
	let i = OPEN.length;
	let lang: 'ts' | null = null;
	for (;;) {
		while (SPACE.test(element.charAt(i))) i++;
		if (element.charAt(i) === '>') break;
		const start = i;
		while (NAME_CHAR.test(element.charAt(i))) i++;
		const name = element.slice(start, i);
		if (name === '') failAt(element, start, file, line, 'Expected ">" to end the <script> tag.');
		if (name !== 'lang') {
			failAt(element, start, file, line, `Expected no <script> attribute other than lang="ts", but found "${name}".`);
		}
		const quote = element.charAt(i + 1);
		const end = element.indexOf(quote, i + 2);
		const value = element.slice(i + 2, end);
		if (element.charAt(i) !== '=' || (quote !== '"' && quote !== "'") || end === -1) {
			failAt(element, start, file, line, 'Expected lang="ts" with a quoted value.');
		}
		if (value !== 'ts') failAt(element, start, file, line, `Expected lang="ts", but found lang="${value}".`);
		if (lang !== null) failAt(element, start, file, line, 'Expected lang="ts" once.');
		lang = 'ts';
		i = end + 1;
	}
	return { lang, content: element.slice(i + 1, element.length - CLOSE.length), contentOffset: i + 1 };
}

/** True for a relative, alias or package specifier that is not a Node built-in and holds no "." or ".." package segment. */
export function allowedSpecifier(from: string): boolean {
	if (from.startsWith('./') || from.startsWith('../') || ALIAS.test(from)) return true;
	const parts = from.split('/');
	const scoped = from.startsWith('@');
	const name = (scoped ? (parts[0] as string).slice(1) : parts[0]) as string;
	if (!SEGMENT.test(name) || BUILTINS.has(name)) return false;
	if (scoped && !(parts.length > 1 && SEGMENT.test(parts[1] as string))) return false;
	return parts.every((segment) => segment !== '.' && segment !== '..');
}

/** Walks the AST with an explicit stack, so a deeply nested program can not overflow the call stack. */
export function findDynamicImport(root: unknown): Node | null {
	const stack = [root];
	while (stack.length > 0) {
		const value = stack.pop();
		if (typeof value !== 'object' || value === null) continue;
		if ((value as Node).type === 'ImportExpression') return value as Node;
		for (const child of Object.values(value)) stack.push(child);
	}
	return null;
}

/**
 * Checks a post's `<script>` element and returns the names its imports bind. `element` is the whole element,
 * from `<script` to `</script>`, starting at column 1 of `line`. Only import declarations of relative, alias
 * or package specifiers are allowed; type-only bindings are checked but not returned. Pass `parts` when the
 * caller already read the open tag with `scriptParts`.
 */
export function parseScript(
	element: string,
	file: string,
	line: number,
	parts: ScriptParts = scriptParts(element, file, line)
): ScriptImport[] {
	const { lang, content, contentOffset } = parts;
	const open = lang === 'ts' ? '<script lang="ts">' : '<script>';
	const shift = contentOffset - open.length;
	const fail = (offset: number, message: string): never => failAt(element, offset + shift, file, line, message);
	let program: { body: Node[] };
	try {
		program = (parse(open + content + CLOSE, { modern: true }).instance as unknown as { content: typeof program })
			.content;
	} catch (error) {
		const { position, message } = error as { position: [number, number]; message: string };
		return failAt(element, position[0] + shift, file, line, `Expected valid ${lang === 'ts' ? 'TypeScript' : 'JavaScript'}: ${message.split('\n')[0]}`);
	}
	const dynamic = findDynamicImport(program);
	if (dynamic !== null) fail(dynamic.start, 'Expected no dynamic import().');
	const imports: ScriptImport[] = [];
	for (const node of program.body) {
		if (node.type !== 'ImportDeclaration') fail(node.start, 'Expected only import declarations in <script>.');
		const { source, specifiers, importKind } = node as Declaration;
		if (!allowedSpecifier(source.value)) {
			fail(source.start, `Expected a relative, alias or package import, but found ${JSON.stringify(source.value)}.`);
		}
		for (const specifier of specifiers) {
			const local = specifier.local.name;
			if (local === 'metadata') {
				fail(specifier.local.start, 'Expected an import name other than "metadata": it is reserved for generated code.');
			}
			if (local.startsWith('Smr__')) {
				fail(
					specifier.local.start,
					'Expected an import name not starting with "Smr__": the prefix is reserved for generated code.'
				);
			}
			if (importKind === 'type' || specifier.importKind === 'type') continue;
			const imported =
				specifier.type === 'ImportDefaultSpecifier'
					? 'default'
					: specifier.type === 'ImportNamespaceSpecifier'
						? '*'
						: ((specifier.imported?.name ?? specifier.imported?.value) as string);
			imports.push({ local, imported, from: source.value });
		}
	}
	return imports;
}
