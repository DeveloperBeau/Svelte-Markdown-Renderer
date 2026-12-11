/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TMP_ROOT } from './helpers/renderGenerated.js';

const run = promisify(execFile);
/** Runs npm, which is npm.cmd on Windows and so needs a shell there. */
const npm = (args: string[], cwd: string) => run('npm', args, { cwd, shell: process.platform === 'win32' });
const ROOT = join(import.meta.dirname, '..');
const DIST = join(ROOT, 'dist');
const NAME = 'svelte-markdown-renderer';

const COMPILER = [
	'compileMarkdown',
	'metadataModule',
	'validateOptions',
	'splitFrontmatter',
	'parseMarkdown',
	'applyLayout',
	'leadParagraph',
	'wrapSections',
	'DEFAULT_ELEMENTS',
	'MarkdownError',
	'isSafeUrl'
];
const ENTRIES: Record<string, string[]> = {
	index: ['svelteMarkdown', ...COMPILER],
	compiler: COMPILER,
	frontmatter: ['splitFrontmatter', 'MarkdownError']
};
const SUBPATHS: Record<string, string> = { index: NAME, compiler: `${NAME}/compiler`, frontmatter: `${NAME}/frontmatter` };

/** Markers that appear in the bundled code once `svelte/compiler`'s parser or Vite's `createFilter` is pulled in. */
const MARKERS = { 'svelte/compiler': 'js_parse_error', vite: 'vite:resolve' };
const MARKER_SOURCES = {
	'svelte/compiler': join(ROOT, 'node_modules', 'svelte', 'src', 'compiler', 'errors.js'),
	vite: join(ROOT, 'node_modules', 'vite', 'dist', 'node', 'chunks', 'node.js')
};

/** A temp folder with the packed package installed, inside the repo so the peer dependencies resolve. */
let installed = '';

beforeAll(async () => {
	await mkdir(TMP_ROOT, { recursive: true });
	installed = await realpath(await mkdtemp(join(TMP_ROOT, 'pack-')));
	const { stdout } = await npm(['pack', '--pack-destination', installed, '--ignore-scripts', '--silent'], ROOT);
	const tarball = join(installed, stdout.trim().split('\n').at(-1) as string);
	await writeFile(join(installed, 'package.json'), JSON.stringify({ name: 'probe', private: true, type: 'module' }));
	await npm(['install', tarball, '--no-save', '--ignore-scripts', '--legacy-peer-deps', '--offline', '--no-audit', '--no-fund', '--silent'], installed);
}, 120000);

afterAll(async () => {
	await rm(installed, { recursive: true, force: true });
});

/** Loads `specifier` with plain Node in a child process, so no test runner resolver can hide a broken import. */
async function nodeImport(specifier: string, cwd: string): Promise<string[]> {
	const code = `const m = await import(${JSON.stringify(specifier)}); console.log(JSON.stringify(Object.keys(m)));`;
	const { stdout } = await run(process.execPath, ['--input-type=module', '-e', code], { cwd });
	return JSON.parse(stdout) as string[];
}

describe('dist entry points', () => {
	it.each(Object.keys(ENTRIES))('dist/%s.js loads in plain Node and exports exactly its list', async (entry) => {
		const keys = await nodeImport(pathToFileURL(join(DIST, `${entry}.js`)).href, ROOT);
		expect(keys.sort()).toEqual([...(ENTRIES[entry] as string[])].sort());
		const loaded = (await import(pathToFileURL(join(DIST, `${entry}.js`)).href)) as object;
		expect(Object.keys(loaded).sort()).toEqual([...(ENTRIES[entry] as string[])].sort());
	});

	it.each(Object.keys(ENTRIES))('the packed package loads %s by package name in plain Node', async (entry) => {
		const keys = await nodeImport(SUBPATHS[entry] as string, installed);
		expect(keys.sort()).toEqual([...(ENTRIES[entry] as string[])].sort());
	});

	it('packs only dist, the changelog, the licence, the readme and package.json', async () => {
		const files = await readdir(join(installed, 'node_modules', NAME));
		expect(files.sort()).toEqual(['CHANGELOG.md', 'LICENSE', 'README.md', 'dist', 'package.json']);
	});
});

describe('browser leak check', () => {
	/** The text of every chunk a Vite client build of `source` (an entry module) writes. */
	async function clientBuild(name: string, source: string): Promise<string> {
		await writeFile(join(installed, `${name}.js`), source);
		const outDir = join(installed, `out-${name}`);
		await build({
			root: installed,
			configFile: false,
			logLevel: 'silent',
			build: { rollupOptions: { input: join(installed, `${name}.js`) }, outDir, minify: false, emptyOutDir: true }
		});
		const files = await readdir(join(outDir, 'assets'));
		const texts = await Promise.all(files.filter((file) => file.endsWith('.js')).map((file) => readFile(join(outDir, 'assets', file), 'utf8')));
		return texts.join('\n');
	}

	it('uses markers that exist in the installed svelte/compiler and vite', async () => {
		for (const [library, marker] of Object.entries(MARKERS)) {
			const source = await readFile(MARKER_SOURCES[library as keyof typeof MARKERS], 'utf8');
			expect(source, `${library} no longer holds ${marker}`).toContain(marker);
		}
	});

	it('keeps svelte/compiler and vite out of a browser build that imports ./frontmatter', { timeout: 60000 }, async () => {
		const code = await clientBuild('probe', `import { splitFrontmatter } from '${NAME}/frontmatter';\nwindow.x = [splitFrontmatter];\n`);
		expect(code).toContain('function splitFrontmatter');
		for (const marker of Object.values(MARKERS)) expect(code).not.toContain(marker);
	});

	it('finds both markers in a control build that imports . and ./compiler', { timeout: 60000 }, async () => {
		const code = await clientBuild(
			'control',
			`import { svelteMarkdown } from '${NAME}';\nimport { compileMarkdown } from '${NAME}/compiler';\nwindow.x = [svelteMarkdown, compileMarkdown];\n`
		);
		for (const marker of Object.values(MARKERS)) expect(code).toContain(marker);
	});
});
