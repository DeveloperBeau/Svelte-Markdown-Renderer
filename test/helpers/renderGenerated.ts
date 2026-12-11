/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compile, VERSION } from 'svelte/compiler';
import type { Component } from 'svelte';
import { render } from 'svelte/server';
import { afterEach } from 'vitest';

/** The gitignored scratch folder: compiled fixtures are cached under `fixtures/`, each render gets a `render-*` folder. */
export const TMP_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '.tmp');
const FIXTURES = 'fixtures';

/** What one generated document compiled and rendered to. */
export type Rendered = { body: string; warnings: string[]; runes: boolean; metadata: unknown };

let folders: string[] = [];

/** Rename errors Windows gives when another writer holds or has just replaced the destination. */
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY', 'EEXIST']);
const RETRIES = 5;

/**
 * Writes `text` to a unique temp name beside `file`, then renames it into place, so readers never see a partial
 * file. Concurrent writers of a content-hashed file write the same text, but on Windows a rename onto a file
 * another writer has open or just replaced fails with EPERM (or EACCES, EBUSY, EEXIST). Such a failure counts as
 * success once `file` holds `text`; otherwise the rename is retried a few times. Reading `file` to check can be
 * busy too, which also means trying again. The temp file is always removed.
 */
export async function writeAtomic(
	file: string,
	text: string,
	move: (from: string, to: string) => Promise<void> = rename,
	read: (file: string) => string = (path) => readFileSync(path, 'utf8')
): Promise<void> {
	/** Whether `file` already holds `text`; a busy read (Windows) counts as not yet, so the loop tries again. */
	const holds = (): boolean => {
		try {
			return existsSync(file) && read(file) === text;
		} catch (error) {
			if (!BUSY.has(String((error as NodeJS.ErrnoException).code))) throw error;
		}
		return false;
	};
	const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
	await writeFile(temp, text);
	try {
		for (let attempt = 1; ; attempt++) {
			try {
				await move(temp, file);
				return;
			} catch (error) {
				if (!BUSY.has(String((error as NodeJS.ErrnoException).code))) throw error;
				if (holds()) return;
				if (attempt === RETRIES) throw error;
				await new Promise((resolve) => setTimeout(resolve, 20));
			}
		}
	} finally {
		await rm(temp, { force: true });
	}
}

/** The absolute path of a fixture, given the relative `from` that `fixture` returned. */
export function fixtureFile(from: string): string {
	return join(TMP_ROOT, 'render-x', from);
}

/**
 * Compiles a fixture component for the server and caches it as `fixtures/<hash>/<name>.svelte.js`, keyed by the
 * Svelte version, the name and the source. Returns its path relative to any render folder, for an element map's
 * `from`. Throws when the component compiles with warnings or not in runes mode.
 */
export async function fixture(name: string, source: string): Promise<string> {
	const hash = createHash('sha256').update(`${VERSION}\0${name}\0${source}`).digest('hex').slice(0, 16);
	const from = `../${FIXTURES}/${hash}/${name}.svelte.js`;
	const file = fixtureFile(from);
	if (existsSync(file)) return from;
	const { js, warnings, metadata } = compile(source, { generate: 'server', filename: `${name}.svelte` });
	if (warnings.length > 0) throw new Error(`Fixture ${name} compiled with warnings: ${warnings.map((w) => w.code).join(', ')}`);
	if (!metadata.runes) throw new Error(`Fixture ${name} did not compile in runes mode.`);
	await mkdir(dirname(file), { recursive: true });
	await writeAtomic(file, js.code);
	return from;
}

/**
 * Compiles each Svelte source for the server (no `runes` flag), writes them all to one fresh `render-*` folder,
 * imports them and renders each with `svelte/server`. Warnings are returned, not thrown, so tests can assert none.
 */
export async function renderGenerated(sources: readonly string[]): Promise<Rendered[]> {
	await mkdir(TMP_ROOT, { recursive: true });
	const folder = await mkdtemp(join(TMP_ROOT, 'render-'));
	folders.push(folder);
	const results: Rendered[] = [];
	for (const [k, source] of sources.entries()) {
		const { js, warnings, metadata } = compile(source, { generate: 'server', filename: `Doc${k}.svelte` });
		const file = join(folder, `Doc${k}.svelte.js`);
		await writeAtomic(file, js.code);
		const mod = (await import(pathToFileURL(file).href)) as { default: Component; metadata?: unknown };
		results.push({ body: render(mod.default).body, warnings: warnings.map((w) => w.code), runes: metadata.runes, metadata: mod.metadata });
	}
	return results;
}

/** The render folders made since the last cleanup. */
export function renderFolders(): string[] {
	return [...folders];
}

/** Removes every render folder made since the last cleanup. */
export async function cleanupRenders(): Promise<void> {
	const done = folders;
	folders = [];
	await Promise.all(done.map((folder) => rm(folder, { recursive: true, force: true })));
}

/** Registers `cleanupRenders` to run after each test of the calling file. */
export function useRenderCleanup(): void {
	afterEach(cleanupRenders);
}
