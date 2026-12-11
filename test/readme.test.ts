/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import ts from 'typescript';
import type { Plugin, ResolvedConfig, Rollup } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileMarkdown } from '../src/domain/compile.js';
import { metadataModule } from '../src/domain/metadataModule.js';
import { MarkdownError } from '../src/entities/MarkdownError.js';
import type { MarkdownOptions } from '../src/entities/options.js';
import { svelteMarkdown } from '../src/infrastructure/vitePlugin.js';
import { renderGenerated, TMP_ROOT, useRenderCleanup } from './helpers/renderGenerated.js';

/**
 * Checks the README's examples against the real compiler, so the docs can not drift. An example is marked with an
 * HTML comment on the line before its fence: `<!-- check: <kind> [name=<id>] [options=<id>] -->`.
 *
 * - `options name=X`: a `vite.config.ts` block. It is run with `svelte-markdown-renderer` pointing at the source,
 *   the options it passes to `svelteMarkdown` are kept as `X`, and the plugin must come first.
 * - `html`: a Markdown block, then an `html` block with the rendered page (lines joined by one space).
 * - `error`: a Markdown block, then a `text` block with `line:column: message`.
 * - `metadata`: a Markdown block, then a `json` block with its metadata.
 * - `compiles`: a Markdown block that compiles, and whose Svelte output compiles without warnings.
 * - `types name=F`: a TypeScript block, saved as `F`. All of them are type-checked together, strictly, with Vite's
 *   client types and `svelte-markdown-renderer` pointing at the source.
 *
 * `options=X` picks the options for a Markdown block; without it they are `{ include: '**\/*.md' }`.
 */

const ROOT = join(import.meta.dirname, '..');
const README = readFileSync(join(ROOT, 'README.md'), 'utf8');
const FILE = '/site/src/posts/post.md';
const DEFAULT_OPTIONS: MarkdownOptions<unknown> = { include: '**/*.md' };
const MARKER = /^<!-- check: (\w+)((?: \w+=[\w.-]+)*) -->$/;
const OPEN = /^(`{3,})(\w*)$/;

type Fence = { lang: string; body: string; line: number; check: Check | null };
type Check = { kind: string; args: Record<string, string> };

/** Every fenced block of the README, in order, with the check marker on the line before it, if any. */
function fences(text: string): Fence[] {
	const lines = text.split('\n');
	const found: Fence[] = [];
	for (let i = 0; i < lines.length; i++) {
		const open = OPEN.exec(lines[i] as string);
		if (open === null) continue;
		const ticks = open[1] as string;
		let end = i + 1;
		while (end < lines.length && lines[end] !== ticks) end++;
		if (end === lines.length) throw new Error(`README line ${i + 1}: the fence is never closed.`);
		const marker = MARKER.exec(lines[i - 1] ?? '');
		const check =
			marker === null
				? null
				: {
						kind: marker[1] as string,
						args: Object.fromEntries((marker[2] as string).trim().split(' ').filter(Boolean).map((pair) => pair.split('=')))
					};
		found.push({ lang: open[2] as string, body: lines.slice(i + 1, end).join('\n'), line: i + 1, check });
		i = end;
	}
	return found;
}

const ALL = fences(README);
const CHECKED = ALL.map((fence, index) => ({ fence, index })).filter(({ fence }) => fence.check !== null);
const named = new Map<string, MarkdownOptions<unknown>>();

/** The fence after the checked one, which must hold the expected result in `lang`. */
function expected(index: number, lang: string): string {
	const next = ALL[index + 1];
	if (next === undefined || next.lang !== lang) throw new Error(`Expected a ${lang} block after README line ${ALL[index]?.line}.`);
	return next.body;
}

function optionsFor(check: Check): MarkdownOptions<unknown> {
	const name = check.args.options;
	if (name === undefined) return DEFAULT_OPTIONS;
	const options = named.get(name);
	if (options === undefined) throw new Error(`No options block named ${name} comes before this check.`);
	return options;
}

/** The rendered page without Svelte's hydration comments. */
function page(body: string): string {
	return body.replace(/<!--[^>]*-->/g, '');
}

let folder = '';
const SHIM = `
export * from ${JSON.stringify(join(ROOT, 'src', 'index.ts'))};
import { svelteMarkdown as real } from ${JSON.stringify(join(ROOT, 'src', 'index.ts'))};
export const seen = [];
export function svelteMarkdown(options) {
	seen.push(options);
	return real(options);
}
`;

beforeAll(async () => {
	await mkdir(TMP_ROOT, { recursive: true });
	folder = await mkdtemp(join(TMP_ROOT, 'readme-'));
	await writeFile(join(folder, 'shim.js'), SHIM);
});

afterAll(async () => {
	await rm(folder, { recursive: true, force: true });
});

useRenderCleanup();

describe('README examples', () => {
	it('marks every Markdown example for checking, and has the checks this test expects', () => {
		const unmarked = ALL.filter((fence) => fence.lang === 'md' && fence.check === null).map((fence) => fence.line);
		expect(unmarked).toEqual([]);
		const kinds = CHECKED.map(({ fence }) => fence.check?.kind);
		expect(new Set(kinds)).toEqual(new Set(['options', 'html', 'error', 'metadata', 'compiles', 'types']));
		expect(CHECKED.length).toBeGreaterThanOrEqual(12);
	});

	// The checks run in README order, since a Markdown example may use options named by an earlier block.
	for (const { fence, index } of CHECKED) {
		const check = fence.check as Check;
		const title = `${check.kind} example at README line ${fence.line}`;

		if (check.kind === 'types') continue;
		if (check.kind === 'options') {
			it(title, async () => {
				expect(fence.lang).toBe('ts');
				const name = check.args.name as string;
				const source = fence.body.replace(/from 'svelte-markdown-renderer'/g, `from './shim.js'`);
				expect(source).toContain("from './shim.js'");
				const file = join(folder, `${name}.ts`);
				await writeFile(file, source);
				const shim = (await import(pathToFileURL(join(folder, 'shim.js')).href)) as { seen: MarkdownOptions<unknown>[] };
				const before = shim.seen.length;
				const config = ((await import(pathToFileURL(file).href)) as { default: { plugins: unknown[] } }).default;
				expect(shim.seen.length).toBe(before + 1);
				const plugins = config.plugins.flat(Infinity) as Plugin[];
				expect(plugins[0]?.name).toBe('svelte-markdown-renderer');
				expect(plugins.some((plugin) => plugin.name.startsWith('vite-plugin-svelte'))).toBe(true);
				named.set(name, shim.seen.at(-1) as MarkdownOptions<unknown>);
			});
		} else if (check.kind === 'html') {
			it(title, async () => {
				const svelte = compileMarkdown(fence.body, FILE, optionsFor(check));
				const [rendered] = await renderGenerated([svelte]);
				expect(rendered?.warnings).toEqual([]);
				expect(page(rendered?.body as string)).toBe(expected(index, 'html').split('\n').join(' '));
			});
		} else if (check.kind === 'error') {
			it(title, () => {
				let error: unknown = null;
				try {
					compileMarkdown(fence.body, FILE, optionsFor(check));
				} catch (caught) {
					error = caught;
				}
				expect(error).toBeInstanceOf(MarkdownError);
				const { line, column, message } = error as MarkdownError;
				expect(`${line}:${column}: ${message}`).toBe(expected(index, 'text'));
			});
		} else if (check.kind === 'metadata') {
			it(title, () => {
				const module = metadataModule(fence.body, FILE, optionsFor(check));
				const prefix = 'export const metadata = ';
				expect(module.startsWith(prefix) && module.endsWith(';')).toBe(true);
				expect(JSON.parse(module.slice(prefix.length, -1))).toEqual(JSON.parse(expected(index, 'json')));
			});
		} else if (check.kind === 'compiles') {
			it(title, () => {
				const svelte = compileMarkdown(fence.body, FILE, optionsFor(check));
				const { warnings } = compile(svelte, { generate: 'server', filename: 'Post.svelte' });
				expect(warnings.map((warning) => warning.code)).toEqual([]);
			});
		} else {
			it(title, () => {
				throw new Error(`Unknown check kind "${check.kind}".`);
			});
		}
	}

	it('type-checks the TypeScript examples together', async () => {
		const blocks = CHECKED.filter(({ fence }) => fence.check?.kind === 'types').map(({ fence }) => fence);
		expect(blocks.length).toBeGreaterThanOrEqual(2);
		const dir = join(folder, 'types');
		await mkdir(dir, { recursive: true });
		const files: string[] = [];
		for (const fence of blocks) {
			expect(fence.lang).toBe('ts');
			// skipLibCheck would skip a .d.ts file, so each block is checked as a plain .ts file.
			const file = join(dir, (fence.check?.args.name as string).replace(/\.d\.ts$/, '.ts'));
			await writeFile(file, fence.body);
			files.push(file);
		}
		// A ?metadata import must get the declared type, not `any`: the expect-error fails if the error goes away.
		const usage = join(dir, 'usage.ts');
		await writeFile(
			usage,
			[
				"import { metadata } from './posts/hello.md?metadata';",
				'export const title: string | undefined = metadata.title;',
				'// @ts-expect-error The metadata is a record of strings.',
				'export const wrong: number = metadata;'
			].join('\n')
		);
		files.push(usage);
		const program = ts.createProgram([...files, join(ROOT, 'node_modules', 'vite', 'client.d.ts')], {
			strict: true,
			noEmit: true,
			skipLibCheck: true,
			target: ts.ScriptTarget.ES2022,
			module: ts.ModuleKind.ESNext,
			moduleResolution: ts.ModuleResolutionKind.Bundler,
			types: [],
			paths: { 'svelte-markdown-renderer': [join(ROOT, 'src', 'index.ts')] }
		});
		const problems = ts
			.getPreEmitDiagnostics(program)
			.map((diagnostic) => `${diagnostic.file?.fileName ?? ''}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`);
		expect(problems).toEqual([]);
	}, 30000);

	it('quotes the plugin error for a .md file outside include word for word', () => {
		const quoted = ALL.find((fence) => fence.lang === 'text' && fence.body.startsWith('Expected a .md file'));
		const made = svelteMarkdown({ include: 'src/**/*.md' });
		(made.configResolved as (config: ResolvedConfig) => void)({ root: '/site' } as ResolvedConfig);
		const handler = (made.transform as unknown as { handler: (this: unknown, code: string, id: string) => unknown }).handler;
		let error: Rollup.RollupError | null = null;
		try {
			handler.call(
				{
					error(raised: Rollup.RollupError): never {
						throw raised;
					}
				},
				'Text.',
				'/site/notes.md'
			);
		} catch (caught) {
			error = caught as Rollup.RollupError;
		}
		expect(error?.message).toBe(`/site/notes.md:1:1: ${quoted?.body}`);
	});

	it('quotes the leading "---" error word for word in Things to know', () => {
		const [quoted] = /A post that starts with a\s+horizontal rule and has no frontmatter fails with `([^`]+)`/.exec(README)?.slice(1) ?? [];
		expect(() => compileMarkdown('---\n\nText.', FILE, DEFAULT_OPTIONS)).toThrow(quoted as string);
	});
});
