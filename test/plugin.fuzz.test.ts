/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { posix, resolve, sep } from 'node:path';
import type { Plugin, ResolvedConfig } from 'vite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { metadataId, svelteMarkdown } from '../src/infrastructure/vitePlugin.js';

/** Vite's fs.allow check as the plugin sees it: by default every file is allowed, so tests need no server config. */
const allow = vi.hoisted(() => ({ check: (_config: unknown, _file: string): boolean => true, calls: [] as unknown[][] }));
vi.mock('vite', async (original) => ({
	...(await original<object>()),
	isFileLoadingAllowed: (config: unknown, file: string) => {
		allow.calls.push([config, file]);
		return allow.check(config, file);
	}
}));

/** The realpath the plugin sees: by default each path is its own real path, so tests need no real files. */
const real = vi.hoisted(() => ({ native: (file: string): string => file }));
vi.mock('node:fs', async (original) => ({
	...(await original<object>()),
	realpathSync: { native: (file: string) => real.native(file) }
}));

const reads = vi.hoisted(() => [] as string[]);
vi.mock('node:fs/promises', async (original) => ({
	...(await original<object>()),
	readFile: async (file: string) => {
		reads.push(file);
		return '---\ntitle: T\n---\n';
	}
}));
import { fuzzIterations, fuzzSeeds, pick, runSeeded, type Random } from './fuzz/prng.js';
import { oneIn, some } from './fuzz/rng.js';

const { dirname, join } = posix;
/** An absolute root as Vite would give it: /proj, or a drive-letter path such as D:/proj on Windows. */
const ROOT = resolve('/proj').split(sep).join('/');
/** ROOT as a regular expression source. */
const ROOT_RE = ROOT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A path under ROOT/src/posts but not ROOT/src/posts/drafts, ending in ".md" with no "?", "#" or "\0". */
const POST = new RegExp(`^${ROOT_RE}/src/posts/(?!drafts/)[^?#\\0]*\\.md$`);
/** Whether the part of `file` after ROOT holds an upper-case letter (ROOT's own drive letter does not count). */
const upper = (file: string) => file.slice(ROOT.length) !== file.slice(ROOT.length).toLowerCase();
const SEGMENTS = ['a', 'b-c', '_d', 'ü', 'x y', '1', 'md', 'post.md', '.hidden'];
/** Query text, including look-alikes of the one exact query this plugin resolves. */
const QUERY_PIECES = ['metadata', 'raw', 'svelte', '&', '=', 'type=style', 'lang.css', '.md', '?', '#', 'url', 'v=1a2b', 'x'];

type Hook = { handler: (this: unknown, ...args: unknown[]) => unknown };

const context = {
	error(error: unknown): never {
		throw error;
	},
	async resolve(source: string, importer: string) {
		return { id: join(dirname(importer), source) };
	}
};

function plugin(include: string): Plugin {
	const made = svelteMarkdown({ include });
	(made.configResolved as (config: ResolvedConfig) => void)({ root: ROOT } as ResolvedConfig);
	return made;
}

function path(next: Random, under: string): string {
	return `${under}/${some(next, 0, 3, () => pick(next, SEGMENTS)).map((s) => `${s}/`).join('')}${pick(next, SEGMENTS)}.md`;
}

function query(next: Random): string {
	return `?${some(next, 0, 4, () => pick(next, QUERY_PIECES)).join('')}`;
}

describe('plugin fuzz: queries on included .md ids pass through, except an exact ?metadata', () => {
	const made = plugin('src/**/*.md');
	const transform = (made.transform as unknown as Hook).handler;
	const resolveId = (made.resolveId as unknown as Hook).handler;
	let exact = 0;

	for (const seed of fuzzSeeds()) {
		it(`seed ${seed}`, async () => {
			const cases: { id: string; suffix: string }[] = [];
			runSeeded(seed, fuzzIterations(), (next) => {
				const id = path(next, `${ROOT}/src`);
				const suffix = oneIn(next, 8) ? '?metadata' : query(next) + (oneIn(next, 4) ? `#${pick(next, QUERY_PIECES)}` : '');
				expect(transform.call(context, '<div>', id + suffix), id + suffix).toBeNull();
				cases.push({ id, suffix });
			});
			for (const { id, suffix } of cases) {
				const result = await resolveId.call(context, `./${id.slice(`${ROOT}/src/`.length)}${suffix}`, `${ROOT}/src/index.ts`, {});
				if (suffix === '?metadata') exact++;
				expect(result, id + suffix).toBe(suffix === '?metadata' ? metadataId(id) : null);
			}
		});
	}

	it('drew the exact ?metadata query along the way', () => {
		expect(exact).toBeGreaterThan(0);
	});
});

describe('plugin fuzz: query-less .md ids outside include always throw "not in include"', () => {
	const made = plugin('src/posts/**/*.md');
	const transform = (made.transform as unknown as Hook).handler;

	for (const seed of fuzzSeeds()) {
		it(`seed ${seed}`, () => {
			runSeeded(seed, fuzzIterations(), (next) => {
				const under = pick(next, [ROOT, `${ROOT}/src`, `${ROOT}/src/postsx`, `${ROOT}/posts`, '/other/src/posts', `${ROOT}/node_modules/p`]);
				const id = path(next, under);
				expect(() => transform.call(context, 'a', id), id).toThrow(/not in include/);
				const included = path(next, `${ROOT}/src/posts`);
				expect((transform.call(context, '', included) as { code: string }).code, included).toContain('<div></div>');
			});
		});
	}
});

/** Segment shapes that glob matching may read differently for include and exclude, put between two folders. */
const SLASHES = ['/', '/', '/', '//', '/./', '/x/../', '/drafts/../', '/../posts/', '///'];

/**
 * The oracle: a path is included only when it is already normalised (so "//", "." and ".." forms are judged as
 * the gate judges them, never by a regex that reads them differently) and then sits under src/posts but not
 * src/posts/drafts, ending in ".md" with no "?", "#" or "\0".
 */
/** The modelled server.fs.allow: every folder except one named "b-c", which the dev server will not serve. */
const servable = (file: string) => !file.includes('/b-c/');

function oracle(file: string): boolean {
	// The modelled filesystem is case-insensitive with every real name in lower case, so only that spelling is real.
	return posix.normalize(file) === file && file.startsWith(ROOT) && !upper(file) && POST.test(file) && servable(file);
}

/** Endings and insertions that try to make a path look like an included .md file. */
const TRICKS = ['', '.md', '?.md', '#.md', '\0.md', '.md?metadata', '.md#x', '.txt', '.md.smr-metadata.js', '/../x.md', '.MD'];

describe('plugin fuzz: forged metadata ids never reach readFile unless they name an included .md file', () => {
	const made = svelteMarkdown({ include: 'src/posts/**/*.md', exclude: 'src/posts/drafts/**' });
	(made.configResolved as (config: ResolvedConfig) => void)({ root: ROOT } as ResolvedConfig);
	const load = (made.load as unknown as Hook).handler;
	const watch = { ...context, addWatchFile() {} };
	const drawn = { included: 0, refused: 0, unnormalised: 0, cased: 0, unservable: 0 };
	// A case-insensitive filesystem where every real name is lower case: any spelling finds the lower-case file.
	beforeEach(() => {
		real.native = (file: string) => file.toLowerCase();
		allow.check = (_config, file) => servable(file);
	});
	afterEach(() => {
		real.native = (file: string) => file;
		allow.check = () => true;
	});

	for (const seed of fuzzSeeds()) {
		it(`seed ${seed}`, async () => {
			const ids: { file: string; included: boolean }[] = [];
			runSeeded(seed, fuzzIterations(), (next) => {
				const under = pick(next, [ROOT, `${ROOT}/src/posts`, `${ROOT}/src/posts/drafts`, `${ROOT}/src`, '/etc', '/other/src/posts']);
				const base = path(next, under).replace(/\//g, () => (oneIn(next, 4) ? pick(next, SLASHES) : '/'));
				const trick = pick(next, TRICKS);
				const stem = oneIn(next, 3) ? base.slice(0, -'.md'.length) + trick : base + trick;
				// One in four is a plain post path, so included ids are drawn often enough to be checked too, and one in
				// four is a case alias: a post or draft path with one name after src/posts upper-cased, the shape that gets
				// past exclude (case-sensitive) on a case-insensitive filesystem.
				const shape = pick(next, ['plain', 'alias', 'forged', 'forged']);
				let file = stem;
				if (shape === 'plain') file = path(next, `${ROOT}/src/posts`);
				if (shape === 'alias') {
					const parts = path(next, pick(next, [`${ROOT}/src/posts`, `${ROOT}/src/posts/drafts`])).split('/');
					const at = 4 + Math.floor(next() * (parts.length - 4));
					file = parts.map((part, k) => (k === at ? part.toUpperCase() : part)).join('/');
				}
				ids.push({ file, included: oracle(file) });
			});
			for (const { file, included } of ids) {
				reads.length = 0;
				let error: unknown = null;
				try {
					await load.call(watch, metadataId(file));
				} catch (caught) {
					error = caught;
				}
				drawn[included ? 'included' : 'refused']++;
				// A case alias that include and exclude (both case-sensitive) and the other checks would let through.
				const aliased = upper(file) && POST.test(file) && posix.normalize(file) === file;
				if (aliased) drawn.cased++;
				// A post path include would serve but fs.allow keeps out.
				if (!servable(file) && POST.test(file) && !upper(file) && posix.normalize(file) === file) drawn.unservable++;
				// An unnormalised path under src/posts (the doubled-slash exclude bypass shape), which must still be refused.
				if (posix.normalize(file) !== file && /\/posts\/.*\.md$/.test(file) && !/[?#\0]/.test(file)) drawn.unnormalised++;
				expect(reads, file).toEqual(included ? [file] : []);
				if (!included) expect(error, file).toMatchObject({ id: '<metadata>' });
			}
		});
	}

	it('drew included and refused ids along the way', () => {
		expect(drawn.included).toBeGreaterThan(0);
		expect(drawn.refused).toBeGreaterThan(0);
		expect(drawn.unnormalised).toBeGreaterThan(0);
		expect(drawn.cased).toBeGreaterThan(0);
		expect(drawn.unservable).toBeGreaterThan(0);
	});
});
