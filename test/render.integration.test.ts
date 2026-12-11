/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { posix, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { build } from 'vite';
import { afterEach, describe, expect, it } from 'vitest';
import { compileMarkdown, leadParagraph, svelteMarkdown, wrapSections, type MarkdownOptions } from '../dist/index.js';
import { validDocument, withInjection } from './fuzz/generate.js';
import { INJECTIONS, RENDER_INJECTIONS, type Injection } from './fuzz/injections.js';
import { fuzzSeeds, pick, prng, type Random } from './fuzz/prng.js';
import { blockTexts } from './helpers/htmlText.js';
import { fixture, renderGenerated, TMP_ROOT, useRenderCleanup } from './helpers/renderGenerated.js';

/** Paths as Vite writes ids: "/" separators on every platform, so they compare equal to ids and errors. */
const slash = (path: string) => path.split(sep).join('/');
const { join } = posix;

useRenderCleanup();

const DOCUMENTS = 20;
const BAD_DOCUMENTS = 5;
/** The seed for the generated documents: the run's random one when there is one, printed on failure. */
const SEED = fuzzSeeds().at(-1) as number;

const BLOCK = '<script>\n\tlet { children } = $props();\n</script>\n\n<div data-block>{@render children?.()}</div>\n';
const PASS = '<script>\n\tlet { children } = $props();\n</script>\n\n{@render children?.()}\n';
const SIZES_MODULE = 'export const size = 1;\n';
const SIZES_SVELTE = '<svelte:options runes={true} />\n<script module>\n\texport const size = 1;\n</script>\n';

const ENTRY = [
	"import { render } from 'svelte/server';",
	"const pages = import.meta.glob('./pages/*.md', { eager: true });",
	"const metadata = import.meta.glob('./pages/*.md', { query: '?metadata', import: 'metadata', eager: true });",
	'export const results = Object.fromEntries(',
	'\tObject.entries(pages).map(([path, page]) => [path, { body: render(page.default).body, metadata: page.metadata }])',
	');',
	'export { metadata };',
	''
].join('\n');

const METADATA_ENTRY = [
	"export const metadata = import.meta.glob('./pages/*.md', { query: '?metadata', import: 'metadata', eager: true });",
	''
].join('\n');

let dirs: string[] = [];

afterEach(async () => {
	await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
	dirs = [];
});

/** A fresh app folder inside the repo (so svelte resolves from node_modules) with the stub modules posts import. */
async function app(): Promise<string> {
	await mkdir(TMP_ROOT, { recursive: true });
	const dir = slash(await realpath(await mkdtemp(join(slash(TMP_ROOT), 'vite-'))));
	dirs.push(dir);
	await mkdir(join(dir, 'pages'));
	await mkdir(join(dir, 'lib'));
	await writeFile(join(dir, 'pages', 'Icon.svelte'), PASS);
	await writeFile(join(dir, 'Block.svelte'), BLOCK);
	await writeFile(join(dir, 'lib', 'sizes.js'), SIZES_MODULE);
	await writeFile(join(dir, 'data.js'), SIZES_MODULE);
	return dir;
}

const options = (): MarkdownOptions => ({
	include: 'pages/*.md',
	components: Object.fromEntries(['Note', 'Callout2', 'A_b'].map((name) => [name, { from: '$ui/Block.svelte' }])),
	layout: [leadParagraph(), wrapSections({ level: 2, breakOn: ['Note'] })]
});

async function buildApp(dir: string, entry: string): Promise<void> {
	await build({
		root: dir,
		configFile: false,
		logLevel: 'silent',
		resolve: { alias: { $lib: join(dir, 'lib'), $ui: dir, '@scope/data/sub': join(dir, 'data.js') } },
		plugins: [svelteMarkdown(options()), svelte({ configFile: false, extensions: ['.svelte', '.md'] })],
		build: { ssr: entry, outDir: join(dir, 'out'), emptyOutDir: true }
	});
}

/** A document with frontmatter in front, after any BOM, so a leading `---` rule is never read as frontmatter. */
function withFrontmatter(source: string, title: string): string {
	const bom = source.startsWith('﻿') ? '﻿' : '';
	return `${bom}---\ntitle: "${title}"\n---\n${source.slice(bom.length)}`;
}

/** The compiled page with its imports pointed at compiled fixtures, for the in-memory harness. */
async function stubbed(svelteSource: string): Promise<string> {
	const swaps: [string, string][] = [
		["'./Icon.svelte'", JSON.stringify(await fixture('Pass', PASS))],
		["'$lib/sizes'", JSON.stringify(await fixture('Sizes', SIZES_SVELTE))],
		["'@scope/data/sub'", JSON.stringify(await fixture('Sizes', SIZES_SVELTE))],
		['"$ui/Block.svelte"', JSON.stringify(await fixture('Block', BLOCK))]
	];
	return swaps.reduce((text, [from, to]) => text.split(from).join(to), svelteSource);
}

describe('Vite SSR build of generated documents', () => {
	it(`renders each page as the in-memory harness does (seed ${SEED})`, async () => {
		const dir = await app();
		const next = prng(SEED);
		const sources = Array.from({ length: DOCUMENTS }, (_, k) => withFrontmatter(validDocument(next).source, `Post ${k} </script>`));
		const names = sources.map((_, k) => `post${String(k).padStart(2, '0')}.md`);
		await Promise.all(sources.map((source, k) => writeFile(join(dir, 'pages', names[k] as string), source)));
		await writeFile(join(dir, 'entry.js'), ENTRY);
		await buildApp(dir, 'entry.js');
		const built = (await import(pathToFileURL(join(dir, 'out', 'entry.js')).href)) as {
			results: Record<string, { body: string; metadata: unknown }>;
			metadata: Record<string, unknown>;
		};
		const compiled = await Promise.all(
			sources.map(async (source, k) => stubbed(compileMarkdown(source, join(dir, 'pages', names[k] as string), options())))
		);
		const harness = await renderGenerated(compiled);
		names.forEach((name, k) => {
			const where = `seed ${SEED}, ${name}:\n${sources[k] as string}`;
			const page = built.results[`./pages/${name}`];
			expect(harness[k]?.warnings, where).toEqual([]);
			expect(blockTexts(page?.body as string), where).toEqual(blockTexts(harness[k]?.body as string));
			expect(page?.metadata, where).toEqual({ title: `Post ${k} </script>` });
			expect(built.metadata[`./pages/${name}`], where).toEqual({ title: `Post ${k} </script>` });
		});
	});

	it(`rejects documents with an injected construct, naming each file and position (seed ${SEED})`, async () => {
		const dir = await app();
		const next: Random = prng(SEED);
		const table: readonly Injection[] = [...INJECTIONS, ...RENDER_INJECTIONS];
		const bad = Array.from({ length: BAD_DOCUMENTS }, (_, k) => {
			const entry = pick(next, table);
			const { source, line, column } = withInjection(next, entry);
			return { name: `bad${k}.md`, entry, source: withFrontmatter(source, 'Bad'), line: line + 3, column };
		});
		await Promise.all(bad.map(({ name, source }) => writeFile(join(dir, 'pages', name), source)));
		await writeFile(join(dir, 'entry.js'), "export const pages = import.meta.glob('./pages/*.md', { eager: true });\n");
		let error: unknown = null;
		try {
			await buildApp(dir, 'entry.js');
		} catch (caught) {
			error = caught;
		}
		const errors = (error as { errors?: { loc: { file: string; line: number; column: number }; message: string }[] }).errors ?? [];
		expect(errors.map((found) => found.loc.file).sort(), String(error)).toEqual(bad.map(({ name }) => join(dir, 'pages', name)));
		for (const found of errors) {
			const expected = bad.find(({ name }) => found.loc.file === join(dir, 'pages', name));
			const where = `seed ${SEED}: ${found.message}\n${expected?.entry.name}\n${expected?.source}`;
			expect(expected, where).toBeDefined();
			expect(found.loc, where).toEqual({ file: join(dir, 'pages', expected?.name as string), line: expected?.line, column: (expected?.column as number) - 1 });
			expect(found.message.startsWith(`${found.loc.file}:${expected?.line}:${expected?.column}: `), where).toBe(true);
		}
	});
});

describe('Vite SSR build of ?metadata globs', () => {
	it('builds metadata modules that neither plugin compiles, even when the bodies would not compile', async () => {
		const dir = await app();
		await writeFile(join(dir, 'pages', 'a.md'), '---\ntitle: A\n---\n<div>not markdown this package accepts</div>\n');
		await writeFile(join(dir, 'pages', 'b.md'), '# also rejected as a page\n');
		await writeFile(join(dir, 'entry.js'), METADATA_ENTRY);
		await buildApp(dir, 'entry.js');
		const built = (await import(pathToFileURL(join(dir, 'out', 'entry.js')).href)) as { metadata: Record<string, unknown> };
		expect(built.metadata).toEqual({ './pages/a.md': { title: 'A' }, './pages/b.md': {} });
	});
});
