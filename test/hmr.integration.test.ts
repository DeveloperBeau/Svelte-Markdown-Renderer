/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { posix, sep } from 'node:path';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { createServer, type EnvironmentModuleNode, type Plugin, type ViteDevServer } from 'vite';
import { afterEach, describe, expect, it } from 'vitest';
import type { Component } from 'svelte';
import { svelteMarkdown } from '../dist/index.js';
import { TMP_ROOT } from './helpers/renderGenerated.js';

/** Paths as Vite writes ids: "/" separators on every platform, so they compare equal to ids and errors. */
const slash = (path: string) => path.split(sep).join('/');
const { join } = posix;

const EXAMPLE = join(slash(import.meta.dirname), '..', 'example');
const METADATA_ID = (file: string) => `\0svelte-markdown-renderer:metadata:${file}.smr-metadata.js`;
const TIMEOUT = 5000;
/** Twice chokidar's 50 ms change throttle. */
const QUIET = 100;

type Update = { environment: string; ids: (string | null)[] };

/**
 * A plugin that records each environment's hot update for the awaited file (after this package's plugin has added
 * to it). `next(file)` resolves once both the client and the ssr environment have seen an update for `file`, and
 * rejects after 5 s.
 */
function probe() {
	const updates: Update[] = [];
	/** Every hot update any environment saw, for the timeout message. */
	const heard: string[] = [];
	let target = '';
	let seen = new Set<string>();
	let done: () => void = () => {};
	const plugin: Plugin = {
		name: 'probe',
		hotUpdate({ file, modules }) {
			heard.push(`hot ${this.environment.name} ${file}`);
			if (file !== target) return;
			updates.push({ environment: this.environment.name, ids: modules.map((mod: EnvironmentModuleNode) => mod.id) });
			seen.add(this.environment.name);
			if (seen.has('client') && seen.has('ssr')) done();
		}
	};
	const next = (file: string) => {
		target = file;
		seen = new Set();
		updates.length = 0;
		return new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => {
				const seenText = heard.length === 0 ? 'none' : heard.join(', ');
				reject(new Error(`No hot update for ${file} within 5 s. Hot updates seen: ${seenText}.`));
			}, TIMEOUT);
			done = () => {
				clearTimeout(timer);
				resolve();
			};
		});
	};
	/** When the watcher last reported each path. */
	const lastEvent = new Map<string, number>();
	/** Records the watcher's own events too, so a timeout shows whether the change reached the watcher at all. */
	const listen = (server: ViteDevServer) =>
		server.watcher.on('all', (event, path) => {
			heard.push(`watch ${event} ${slash(path)}`);
			lastEvent.set(slash(path), Date.now());
		});
	/**
	 * Writes `text` to `file` and resolves once both environments saw the hot update. The watcher drops a "change"
	 * for a path that comes within 50 ms of the last one it reported for that path (chokidar's change throttle,
	 * used whenever it watches with fs.watch: on Linux and Windows, and here everywhere), so the write waits until
	 * QUIET ms have passed since the file's last event.
	 */
	const edit = async (file: string, text: string): Promise<void> => {
		const wait = (lastEvent.get(file) ?? 0) + QUIET - Date.now();
		if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
		const updated = next(file);
		await writeFile(file, text);
		await updated;
	};
	return { plugin, updates, edit, listen };
}

let dirs: string[] = [];

afterEach(async () => {
	await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
	dirs = [];
});

/**
 * A real-path temp folder inside the repo (so svelte resolves from node_modules) holding a copy of the example
 * app in `app/` and, outside that root, a `content/` folder with one more post.
 */
async function workspace(): Promise<{ root: string; outside: string }> {
	await mkdir(TMP_ROOT, { recursive: true });
	const dir = slash(await realpath(await mkdtemp(join(slash(TMP_ROOT), 'hmr-'))));
	dirs.push(dir);
	const root = join(dir, 'app');
	await cp(EXAMPLE, root, { recursive: true });
	await mkdir(join(dir, 'content'));
	const outside = join(dir, 'content', 'note.md');
	await writeFile(outside, '---\ntitle: Outside\n---\nA note.\n');
	return { root, outside };
}

/**
 * Resolves once the dev server's file watcher reports events: it waits for the watcher's "ready" (its first scan
 * of the root is done) and then for the "add" of a scratch file written into `dir`. Until then an edit can land
 * before the watcher sees the file, and its change event never comes.
 */
async function watcherLive(server: ViteDevServer, dir: string): Promise<void> {
	const watcher = server.watcher as ViteDevServer['watcher'] & { _readyEmitted?: boolean };
	if (watcher._readyEmitted !== true) await new Promise<void>((resolve) => watcher.once('ready', () => resolve()));
	const scratch = join(dir, `watch-probe-${Date.now()}.txt`);
	const added = new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(`The watcher never reported ${scratch}.`)), TIMEOUT);
		const onAdd = (path: string) => {
			if (slash(path) !== scratch) return;
			clearTimeout(timer);
			watcher.off('add', onAdd);
			resolve();
		};
		watcher.on('add', onAdd);
	});
	await writeFile(scratch, 'x');
	await added;
}

/** The page rendered with the server's own copy of svelte/server, and its metadata title. */
async function page(server: ViteDevServer): Promise<{ html: string; title: unknown }> {
	const { render } = (await server.ssrLoadModule('svelte/server')) as { render(component: Component): { body: string } };
	const mod = (await server.ssrLoadModule('/src/page.md')) as { default: Component };
	const meta = (await server.ssrLoadModule('/src/page.md?metadata')) as { metadata: { title: string } };
	return { html: render(mod.default).body, title: meta.metadata.title };
}

describe('dev server hot updates', () => {
	it('updates the page and its metadata module, reports errors and recovers', { timeout: 30000 }, async () => {
		const { root, outside } = await workspace();
		const file = join(root, 'src', 'page.md');
		const { plugin, updates, edit, listen } = probe();
		const server = await createServer({
			root,
			configFile: false,
			logLevel: 'silent',
			// The fs.watch watcher that Linux and Windows use, on every platform: macOS would otherwise use fsevents,
			// which hides the change throttle that `edit` has to wait out, so local runs would not show it.
			server: { middlewareMode: true, ws: false, watch: { useFsEvents: false, usePolling: false } },
			plugins: [
				svelteMarkdown({ include: ['src/**/*.md', '../content/*.md'] }),
				svelte({ configFile: false, extensions: ['.svelte', '.md'] }),
				plugin
			]
		});
		try {
			expect(await page(server)).toEqual({ html: expect.stringContaining('<h2>A heading</h2>'), title: 'Hello from Markdown' });
			await server.environments.client.transformRequest('/src/page.md');
			await server.environments.client.transformRequest('/src/page.md?metadata');
			const ssr = server.environments.ssr.moduleGraph;
			const metadataModule = ssr.getModuleById(METADATA_ID(file));
			const pageModule = ssr.getModuleById(file);
			expect(metadataModule?.transformResult).not.toBeNull();
			expect(pageModule?.transformResult).not.toBeNull();
			// The watched file is recorded as an import of the metadata module, so a change reaches its importers.
			expect([...(metadataModule?.importedModules ?? [])].map((mod) => mod.file)).toContain(file);
			listen(server);
			await watcherLive(server, join(root, 'src'));

			// 1. An edit to the body and title invalidates both modules, and the client update holds the metadata.
			await edit(file, '---\ntitle: A new title\n---\n## A new heading\n\nNew text.\n');
			expect(metadataModule?.transformResult).toBeNull();
			expect(pageModule?.transformResult).toBeNull();
			const client = updates.find((update) => update.environment === 'client');
			expect(client?.ids).toContain(METADATA_ID(file));
			expect(client?.ids).toContain(file);
			expect(await page(server)).toEqual({ html: expect.stringContaining('<h2>A new heading</h2>'), title: 'A new title' });

			// 2. Invalid Markdown rejects with its position; fixing it recovers.
			await edit(file, '---\ntitle: Broken\n---\n## Heading\n\nA [link](javascript:x).\n');
			let error: unknown = null;
			try {
				await server.ssrLoadModule('/src/page.md');
			} catch (caught) {
				error = caught;
			}
			expect(error).toMatchObject({ loc: { file, line: 6, column: 2 } });
			expect((error as Error).message).toContain(`${file}:6:3: Expected a relative URL`);
			await edit(file, '---\ntitle: Fixed\n---\n## Fixed heading\n');
			expect(await page(server)).toEqual({ html: expect.stringContaining('<h2>Fixed heading</h2>'), title: 'Fixed' });

			// 3. A post outside the root is watched only because its metadata module asked for it. Its /@fs/ URL needs a
			// "/" before a Windows drive letter.
			const read = async () => ((await server.ssrLoadModule(`/@fs${outside.startsWith('/') ? '' : '/'}${outside}?metadata`)) as { metadata: { title: string } }).metadata.title;
			expect(await read()).toBe('Outside');
			await edit(outside, '---\ntitle: Outside, edited\n---\nA note.\n');
			expect(await read()).toBe('Outside, edited');
		} finally {
			await server.close();
		}
	});
});
