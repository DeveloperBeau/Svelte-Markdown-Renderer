/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { cleanupRenders, fixture, fixtureFile, renderFolders, renderGenerated, TMP_ROOT, useRenderCleanup, writeAtomic } from './renderGenerated.js';

useRenderCleanup();

const PASS = '<script>\n\tlet { children } = $props();\n</script>\n\n{@render children?.()}\n';
/** A source no earlier run has cached, so each test starts from a miss. */
const fresh = (body = PASS) => `${body}<!-- ${randomUUID()} -->\n`;

/** Fixture folders these tests made, removed at the end since their sources are never used again. */
const made = new Set<string>();
const track = (from: string): string => {
	made.add(dirname(fixtureFile(from)));
	return from;
};
afterAll(() => {
	for (const folder of made) rmSync(folder, { recursive: true, force: true });
});

describe('before any render', () => {
	it('has no render folders', () => {
		expect(renderFolders()).toEqual([]);
	});
});

describe('TMP_ROOT', () => {
	it('is the gitignored test/.tmp folder', () => {
		const here = dirname(fileURLToPath(import.meta.url));
		expect(TMP_ROOT).toBe(join(here, '..', '.tmp'));
	});
});

describe('fixture', () => {
	it('compiles a component once and returns a relative path from a render folder to it', async () => {
		const from = track(await fixture('Miss', fresh()));
		expect(from).toMatch(/^\.\.\/fixtures\/[0-9a-f]{16}\/Miss\.svelte\.js$/);
		const file = fixtureFile(from);
		expect(relative(TMP_ROOT, file).split(sep)[0]).toBe('fixtures');
		expect(readFileSync(file, 'utf8')).toContain("from 'svelte/internal/server'");
	});

	it('returns the same file on a cache hit without writing it again', async () => {
		const source = fresh();
		const from = track(await fixture('Hit', source));
		writeFileSync(fixtureFile(from), 'export default "marker";');
		expect(await fixture('Hit', source)).toBe(from);
		expect(readFileSync(fixtureFile(from), 'utf8')).toBe('export default "marker";');
	});

	it('writes a new file on a cache miss: another source or another name', async () => {
		const source = fresh();
		const a = track(await fixture('Same', source));
		const b = track(await fixture('Same', fresh()));
		const c = track(await fixture('Other', source));
		expect(new Set([a, b, c]).size).toBe(3);
		for (const from of [a, b, c]) expect(existsSync(fixtureFile(from))).toBe(true);
	});

	it('is safe under concurrent writes: one final file and no temp files left', async () => {
		const source = fresh();
		const all = await Promise.all(Array.from({ length: 6 }, () => fixture('Busy', source)));
		expect(new Set(all.map(track)).size).toBe(1);
		const file = fixtureFile(all[0] as string);
		expect(readdirSync(dirname(file))).toEqual(['Busy.svelte.js']);
		expect(readFileSync(file, 'utf8')).toContain('export default function Busy');
	});

	it('rejects a component that compiles with warnings', async () => {
		await expect(fixture('Warns', fresh('<script>\n\tlet { children } = $props();\n</script>\n\n<img src="x" />\n'))).rejects.toThrow(
			/^Fixture Warns compiled with warnings: a11y_missing_attribute$/
		);
		const two = '<script>\n\tlet { children } = $props();\n</script>\n\n<img src="x" />\n<img src="y" />\n';
		await expect(fixture('Warns', fresh(two))).rejects.toThrow(
			/^Fixture Warns compiled with warnings: a11y_missing_attribute, a11y_missing_attribute$/
		);
	});

	it('rejects a component that does not compile in runes mode', async () => {
		await expect(fixture('Legacy', fresh('<script>\n\texport let a = 1;\n</script>\n\n{a}\n'))).rejects.toThrow(
			'Fixture Legacy did not compile in runes mode.'
		);
	});
});

let lastFolders: string[] = [];

describe('renderGenerated', () => {
	it('compiles, writes, imports and renders each document, in order', async () => {
		const child = track(await fixture('Child', fresh()));
		const docs = [
			`<script module>\n\texport const metadata = { a: 1 };\n</script>\n<script>\n\timport C from ${JSON.stringify(child)};\n</script>\n<p><C>{"x"}</C></p>\n`,
			'<svelte:options runes={true} />\n<p>{"y"}</p>\n'
		];
		const [first, second] = await renderGenerated(docs);
		expect(first).toMatchObject({ body: '<!--[--><p><!---->x<!----><!----></p><!--]-->', warnings: [], metadata: { a: 1 } });
		expect(first?.runes).toBe(false);
		expect(second).toMatchObject({ body: expect.stringContaining('<p>y</p>'), warnings: [], runes: true, metadata: undefined });
		lastFolders = renderFolders();
		expect(lastFolders).toHaveLength(1);
		const folder = lastFolders[0] as string;
		expect(relative(TMP_ROOT, folder)).toMatch(/^render-/);
		expect(readdirSync(folder).sort()).toEqual(['Doc0.svelte.js', 'Doc1.svelte.js']);
	});

	it('removed the folder of the previous test after it ran', () => {
		expect(lastFolders).toHaveLength(1);
		expect(existsSync(lastFolders[0] as string)).toBe(false);
		expect(renderFolders()).toEqual([]);
	});

	it('reports compile warnings of a generated document instead of failing', async () => {
		const [result] = await renderGenerated(['<svelte:options runes={true} />\n<img src="x" />\n']);
		expect(result?.warnings).toEqual(['a11y_missing_attribute']);
	});

	it('cleans up without failing when a folder is already gone', async () => {
		await renderGenerated(['<p>a</p>']);
		rmSync(renderFolders()[0] as string, { recursive: true });
		await expect(cleanupRenders()).resolves.toBeUndefined();
		expect(renderFolders()).toEqual([]);
	});

	it('uses one folder per call', async () => {
		await renderGenerated(['<p>a</p>']);
		await renderGenerated(['<p>b</p>']);
		expect(new Set(renderFolders()).size).toBe(2);
		await cleanupRenders();
		expect(renderFolders()).toEqual([]);
	});
});

describe('writeAtomic', () => {
	const dir = join(TMP_ROOT, `atomic-${randomUUID()}`);
	afterAll(() => rmSync(dir, { recursive: true, force: true }));
	const failure = (code: string) => Object.assign(new Error(`${code}: rename`), { code });

	it.each(['EPERM', 'EACCES', 'EBUSY', 'EEXIST'])('treats %s as success when the file already holds the text, and removes the temp file', async (code) => {
		mkdirSync(dir, { recursive: true });
		const file = join(dir, `same-${code}.js`);
		writeFileSync(file, 'text');
		const move = async () => {
			throw failure(code);
		};
		await writeAtomic(file, 'text', move);
		expect(readdirSync(dir).filter((name) => name.startsWith(`same-${code}`))).toEqual([`same-${code}.js`]);
	});

	it('retries a busy rename while the file holds other text, then succeeds', async () => {
		mkdirSync(dir, { recursive: true });
		const file = join(dir, 'retry.js');
		writeFileSync(file, 'old');
		let calls = 0;
		const move = async (from: string, to: string) => {
			calls++;
			if (calls < 3) throw failure('EPERM');
			await rename(from, to);
		};
		await writeAtomic(file, 'new', move);
		expect(calls).toBe(3);
		expect(readFileSync(file, 'utf8')).toBe('new');
		expect(readdirSync(dir).filter((name) => name.startsWith('retry'))).toEqual(['retry.js']);
	});

	it('gives up after five busy renames, and when the file is missing, removing the temp file', async () => {
		mkdirSync(dir, { recursive: true });
		const file = join(dir, 'stuck.js');
		let calls = 0;
		const move = async () => {
			calls++;
			throw failure('EPERM');
		};
		await expect(writeAtomic(file, 'text', move)).rejects.toThrow('EPERM: rename');
		expect(calls).toBe(5);
		expect(readdirSync(dir).filter((name) => name.startsWith('stuck'))).toEqual([]);
	});

	it('retries when reading the file to compare is busy too, and succeeds once it reads the same text', async () => {
		mkdirSync(dir, { recursive: true });
		const file = join(dir, 'busy-read.js');
		writeFileSync(file, 'text');
		let reads = 0;
		const move = async () => {
			throw failure('EPERM');
		};
		const read = (path: string) => {
			reads++;
			if (reads < 3) throw failure('EBUSY');
			return readFileSync(path, 'utf8');
		};
		await writeAtomic(file, 'text', move, read);
		expect(reads).toBe(3);
		expect(readdirSync(dir).filter((name) => name.startsWith('busy-read'))).toEqual(['busy-read.js']);
	});

	it('rethrows any other error from reading the file to compare, removing the temp file', async () => {
		mkdirSync(dir, { recursive: true });
		const file = join(dir, 'bad-read.js');
		writeFileSync(file, 'text');
		const move = async () => {
			throw failure('EPERM');
		};
		const read = () => {
			throw failure('EIO');
		};
		await expect(writeAtomic(file, 'text', move, read)).rejects.toThrow('EIO: rename');
		expect(readdirSync(dir).filter((name) => name.startsWith('bad-read'))).toEqual(['bad-read.js']);
	});

	it('rethrows any other rename error at once, removing the temp file', async () => {
		mkdirSync(dir, { recursive: true });
		const file = join(dir, 'other.js');
		writeFileSync(file, 'text');
		let calls = 0;
		const move = async () => {
			calls++;
			throw failure('ENOSPC');
		};
		await expect(writeAtomic(file, 'text', move)).rejects.toThrow('ENOSPC: rename');
		expect(calls).toBe(1);
		const noCode = async () => {
			throw new Error('plain');
		};
		await expect(writeAtomic(file, 'text', noCode)).rejects.toThrow('plain');
		expect(readdirSync(dir).filter((name) => name.startsWith('other'))).toEqual(['other.js']);
	});
});
