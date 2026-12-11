/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { dirname, resolve } from 'node:path';
import type { Plugin, ResolvedConfig } from 'vite';
import { describe, expect, it } from 'vitest';
import { metadataId, svelteMarkdown } from '../src/infrastructure/vitePlugin.js';
import { fuzzIterations, fuzzSeeds, pick, runSeeded, type Random } from './fuzz/prng.js';
import { oneIn, some } from './fuzz/rng.js';

const ROOT = '/proj';
const SEGMENTS = ['a', 'b-c', '_d', 'ü', 'x y', '1', 'md', 'post.md', '.hidden'];
/** Query text, including look-alikes of the one exact query this plugin resolves. */
const QUERY_PIECES = ['metadata', 'raw', 'svelte', '&', '=', 'type=style', 'lang.css', '.md', '?', '#', 'url', 'v=1a2b', 'x'];

type Hook = { handler: (this: unknown, ...args: unknown[]) => unknown };

const context = {
	error(error: unknown): never {
		throw error;
	},
	async resolve(source: string, importer: string) {
		return { id: resolve(dirname(importer), source) };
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
