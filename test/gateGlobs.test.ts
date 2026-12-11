/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

/** Files under a repo directory, as repo-relative posix paths. */
function listFiles(dir: string): string[] {
	if (!existsSync(join(root, dir))) return [];
	return readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile())
		.map((e) => relative(root, join(e.parentPath, e.name)).split('\\').join('/'));
}

/** `*` and `**` cross `/`, and `**` followed by `/` also matches no directory at all. */
function toRegex(pattern: string): RegExp {
	const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '\0').replace(/\*+/g, '.*').replace(/\0/g, '(.*/)?');
	return new RegExp(`^${escaped}$`);
}

/** Ordered include and exclude rules; the last rule that matches decides. */
function selects(rules: string[], file: string, excludePrefix: string): boolean {
	let selected = false;
	for (const rule of rules) {
		const negated = rule.startsWith(excludePrefix);
		if (toRegex(negated ? rule.slice(excludePrefix.length) : rule).test(file)) selected = !negated;
	}
	return selected;
}

const pathRules = (text: string) => text.split('\n').filter((l) => l !== '');
const strykerRules = (config: { mutate: string[] }) => config.mutate;

function disagreements(paths: string[], stryker: string[], universe: string[]): string[] {
	return universe.filter((f) => selects(paths, f, ':!') !== selects(stryker, f, '!'));
}

/** True when the source holds only type declarations, so it emits no runtime code. */
function isTypeOnly(source: string): boolean {
	const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
	return !/\bexport\s+(?!type\b|interface\b)/.test(code) && !/\bimport\s+(?!type\b)/.test(code);
}

const SYNTHETIC = [
	'src/index.ts',
	'src/compiler.ts',
	'src/domain/parse.ts',
	'src/domain/deep/more.ts',
	'src/domain/types.d.ts',
	'src/domain/parse.test.ts',
	'src/infrastructure/vitePlugin.ts',
	'src/entities/types.ts',
	'src/entities/MarkdownError.ts',
	'test/helpers/ringCheck.ts',
	'test/helpers/extra.test.ts',
	'test/fuzz/prng.ts',
	'test/fuzz/prng.test.ts',
	'test/architecture.test.ts',
	'test/setup/buildDist.ts',
	'scripts/x.ts'
];

const pathsText = read('.github/mutate-paths.txt');
const paths = pathRules(pathsText);
const stryker = JSON.parse(read('stryker.config.json')) as { mutate: string[] };
const universe = [...new Set([...SYNTHETIC, ...listFiles('src'), ...listFiles('test'), ...listFiles('scripts')])];

describe('mutation gate globs', () => {
	it('mutate-paths.txt and stryker.config.json select the same files', () => {
		expect(disagreements(paths, strykerRules(stryker), universe)).toEqual([]);
	});

	it('covers every file in src/domain and src/infrastructure', () => {
		const real = [...listFiles('src/domain'), ...listFiles('src/infrastructure')].filter(
			(f) => f.endsWith('.ts') && !f.endsWith('.d.ts')
		);
		for (const file of [...real, 'src/domain/new.ts', 'src/domain/deep/new.ts', 'src/infrastructure/new.ts']) {
			expect(selects(paths, file, ':!'), `paths: ${file}`).toBe(true);
			expect(selects(strykerRules(stryker), file, '!'), `stryker: ${file}`).toBe(true);
		}
	});

	it('covers the test helpers and fuzz modules', () => {
		for (const file of ['test/helpers/ringCheck.ts', 'test/fuzz/prng.ts']) {
			expect(selects(paths, file, ':!')).toBe(true);
			expect(selects(strykerRules(stryker), file, '!')).toBe(true);
		}
	});

	it('mutates MarkdownError.ts and no other entities file', () => {
		for (const [rules, prefix] of [
			[paths, ':!'],
			[strykerRules(stryker), '!']
		] as const) {
			expect(selects([...rules], 'src/entities/MarkdownError.ts', prefix)).toBe(true);
			expect(selects([...rules], 'src/entities/types.ts', prefix)).toBe(false);
		}
	});

	it('never mutates a test file or a declaration file', () => {
		const mutated = (rules: string[], prefix: string) => universe.filter((f) => selects(rules, f, prefix));
		for (const list of [mutated(paths, ':!'), mutated(strykerRules(stryker), '!')]) {
			expect(list.filter((f) => f.endsWith('.test.ts') || f.endsWith('.d.ts'))).toEqual([]);
		}
	});

	it('holds only type-only files plus MarkdownError.ts in src/entities', () => {
		const offenders = listFiles('src/entities')
			.filter((f) => f !== 'src/entities/MarkdownError.ts')
			.filter((f) => !isTypeOnly(read(f)));
		expect(offenders).toEqual([]);
	});

	it('excludes the render fuzz, integration and perf tests from the mutation run', () => {
		const config = read('vitest.mutation.config.ts');
		for (const glob of ['**/*.fuzz.render.test.ts', '**/*.integration.test.ts', '**/*.perf.test.ts']) {
			expect(config).toContain(`'${glob}'`);
		}
		expect(config).toContain("process.env.FUZZ_FIXED_ONLY = '1'");
	});
});

describe('mutation gate globs: the checks themselves', () => {
	it('detects a file one list selects and the other does not', () => {
		expect(disagreements(paths, ['src/domain/*.ts'], ['src/index.ts', 'src/domain/a.ts'])).toEqual(['src/index.ts']);
		expect(disagreements(['src/*.ts'], ['src/domain/*.ts'], ['src/index.ts', 'src/domain/a.ts'])).toEqual([
			'src/index.ts'
		]);
	});

	it('applies rules in order with the last match winning', () => {
		const rules = ['src/*.ts', ':!src/entities/*.ts', 'src/entities/MarkdownError.ts', ':!*.test.ts'];
		expect(selects(rules, 'src/entities/MarkdownError.ts', ':!')).toBe(true);
		expect(selects(rules, 'src/entities/t.ts', ':!')).toBe(false);
		expect(selects(rules, 'src/domain/a.test.ts', ':!')).toBe(false);
		expect(selects(rules, 'test/a.ts', ':!')).toBe(false);
	});

	it('treats dots literally and anchors the pattern', () => {
		expect(toRegex('a.ts').test('abts')).toBe(false);
		expect(toRegex('a.ts').test('xa.ts')).toBe(false);
		expect(toRegex('a.ts').test('a.tsx')).toBe(false);
		expect(toRegex('src/*.ts').test('src/a/b.ts')).toBe(true);
		expect(toRegex('src/**/*.ts').test('src/b.ts')).toBe(true);
		expect(toRegex('src/**/*.ts').test('src/a/b.ts')).toBe(true);
		expect(toRegex('src/**/*.ts').test('srcb.ts')).toBe(false);
	});

	it('classifies type-only sources', () => {
		expect(isTypeOnly("import type { A } from './a.js';\nexport type B = A;\nexport interface C {}")).toBe(true);
		expect(isTypeOnly('// export const hidden = 1;\nexport type X = 1;')).toBe(true);
		expect(isTypeOnly('export const x = 1;')).toBe(false);
		expect(isTypeOnly("export { a } from './a.js';")).toBe(false);
		expect(isTypeOnly("import { a } from './a.js';\nexport type X = typeof a;")).toBe(false);
		expect(isTypeOnly('export class E {}')).toBe(false);
	});
});
