/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { posix, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { build } from 'vite';
import { afterEach, describe, expect, it } from 'vitest';
import { svelteMarkdown } from '../dist/index.js';
import { TMP_ROOT } from './helpers/renderGenerated.js';

/** Paths as Vite writes ids: "/" separators on every platform, so they compare equal to ids and errors. */
const slash = (path: string) => path.split(sep).join('/');
const { join } = posix;

const EXAMPLE = join(slash(import.meta.dirname), '..', 'example');
let outDirs: string[] = [];

afterEach(async () => {
	await Promise.all(outDirs.map((dir) => rm(dir, { recursive: true, force: true })));
	outDirs = [];
});

/** A fresh output folder inside the repo, so the built server bundle can import svelte from node_modules. */
async function outDir(): Promise<string> {
	await mkdir(TMP_ROOT, { recursive: true });
	const dir = slash(await mkdtemp(join(slash(TMP_ROOT), 'example-')));
	outDirs.push(dir);
	return dir;
}

async function buildExample(entry: string, out: string) {
	return build({
		root: EXAMPLE,
		configFile: false,
		logLevel: 'silent',
		plugins: [svelteMarkdown({ include: '**/*.md' }), svelte({ configFile: false, extensions: ['.svelte', '.md'] })],
		build: { ssr: entry, outDir: out, emptyOutDir: true }
	});
}

describe('example app', () => {
	it('builds for the server and renders the page with its heading and metadata', async () => {
		const out = await outDir();
		await buildExample('src/entry-server.ts', out);
		const { render } = (await import(pathToFileURL(join(out, 'entry-server.js')).href)) as {
			render(): { html: string; metadata: unknown };
		};
		const { html, metadata } = render();
		expect(html).toContain('<h2>A heading</h2>');
		expect(html).toContain('<p>Some <strong>bold</strong> text and a <a href="https://example.com">link</a>.</p>');
		expect(metadata).toEqual({ title: 'Hello from Markdown' });
	});

	it('rejects the unsafe page with its file and position', async () => {
		let error: unknown = null;
		try {
			await buildExample('bad/page.md', await outDir());
		} catch (caught) {
			error = caught;
		}
		const first = (error as { errors?: { loc: { file: string; line: number; column: number }; message: string }[] }).errors?.[0];
		expect(first?.loc.file.endsWith('/example/bad/page.md'), JSON.stringify(first)).toBe(true);
		expect(first?.loc).toMatchObject({ line: 6, column: 2 });
		expect(first?.message.startsWith(`${join(EXAMPLE, 'bad', 'page.md')}:6:3: Expected a relative URL`), first?.message).toBe(true);
	});
});
