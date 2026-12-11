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

type Style = 'git' | 'minimatch';

/**
 * git style (mutate-paths.txt): `*` matches anything, including `/`.
 * minimatch style (Stryker): `*` stops at `/`, `**` crosses it, and `**` followed by `/` may match no directory.
 */
function toRegex(pattern: string, style: Style): RegExp {
	const body = pattern.replace(/\*\*\/|\*+|[.+?^${}()|[\]\\]/g, (token) => {
		if (token === '**/') return style === 'git' ? '.*/' : '(?:.*/)?';
		if (token.startsWith('*')) return style === 'git' || token.length > 1 ? '.*' : '[^/]*';
		return `\\${token}`;
	});
	return new RegExp(`^${body}$`);
}

/** Ordered include and exclude rules; a rule starting with `!` excludes, and the last rule that matches decides. */
function selects(rules: string[], file: string, style: Style): boolean {
	let selected = false;
	for (const rule of rules) {
		const negated = rule.startsWith('!');
		if (toRegex(negated ? rule.slice(1) : rule, style).test(file)) selected = !negated;
	}
	return selected;
}

const pathRules = (text: string) => text.split('\n').filter((l) => l !== '' && !l.startsWith('#'));
const strykerRules = (config: { mutate: string[] }) => config.mutate;

function disagreements(paths: string[], stryker: string[], universe: string[]): string[] {
	return universe.filter((f) => selects(paths, f, 'git') !== selects(stryker, f, 'minimatch'));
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
	'src/infrastructure/deep/er/more.ts',
	'src/domain/types.d.ts',
	'src/domain/parse.test.ts',
	'src/infrastructure/vitePlugin.ts',
	'src/entities/types.ts',
	'src/entities/MarkdownError.ts',
	'test/helpers/ringCheck.ts',
	'test/helpers/deep/nested.ts',
	'test/helpers/extra.test.ts',
	'test/fuzz/prng.ts',
	'test/fuzz/deep/nested.ts',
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
			expect(selects(paths, file, 'git'), `paths: ${file}`).toBe(true);
			expect(selects(strykerRules(stryker), file, 'minimatch'), `stryker: ${file}`).toBe(true);
		}
	});

	it('covers the test helpers and fuzz modules', () => {
		for (const file of [
			'test/helpers/ringCheck.ts',
			'test/helpers/deep/nested.ts',
			'test/fuzz/prng.ts',
			'test/fuzz/deep/nested.ts'
		]) {
			expect(selects(paths, file, 'git')).toBe(true);
			expect(selects(strykerRules(stryker), file, 'minimatch')).toBe(true);
		}
	});

	it('mutates MarkdownError.ts and no other entities file', () => {
		for (const [rules, style] of [
			[paths, 'git'],
			[strykerRules(stryker), 'minimatch']
		] as const) {
			expect(selects(rules, 'src/entities/MarkdownError.ts', style)).toBe(true);
			expect(selects(rules, 'src/entities/types.ts', style)).toBe(false);
			expect(selects(rules, 'src/entities/deep/types.ts', style)).toBe(false);
		}
	});

	it('never mutates a test file or a declaration file', () => {
		const mutated = (rules: string[], style: Style) => universe.filter((f) => selects(rules, f, style));
		for (const list of [mutated(paths, 'git'), mutated(strykerRules(stryker), 'minimatch')]) {
			expect(list.filter((f) => f.endsWith('.test.ts') || f.endsWith('.d.ts'))).toEqual([]);
		}
	});

	it('holds only type-only files plus MarkdownError.ts in src/entities', () => {
		const offenders = listFiles('src/entities')
			.filter((f) => f !== 'src/entities/MarkdownError.ts')
			.filter((f) => !isTypeOnly(read(f)));
		expect(offenders).toEqual([]);
	});

	it('excludes the render fuzz, integration, type and perf tests from the mutation run', () => {
		const config = read('vitest.mutation.config.ts');
		for (const glob of ['**/*.fuzz.render.test.ts', '**/*.integration.test.ts', '**/*.test-d.ts', '**/*.perf.test.ts']) {
			expect(config).toContain(`'${glob}'`);
		}
		expect(config).toContain("env: { FUZZ_FIXED_ONLY: '1' }");
		expect(config).not.toContain('typecheck');
	});

	it('type-checks the test-d files only in the integration project, after its dist build', () => {
		const config = read('vitest.config.ts');
		expect(config).toContain("typecheck: { enabled: true, include: ['test/**/*.test-d.ts']");
		const integration = config.slice(config.indexOf("name: 'integration'"));
		expect(integration).toContain("globalSetup: ['test/setup/buildDist.ts']");
		expect(integration).toContain('typecheck:');
		expect(config.slice(0, config.indexOf("name: 'integration'"))).not.toContain('typecheck');
	});
});

describe('mutation gate globs: the checks themselves', () => {
	it('detects a file one list selects and the other does not', () => {
		expect(disagreements(['src/*.ts'], ['src/domain/*.ts'], ['src/index.ts', 'src/domain/a.ts'])).toEqual([
			'src/index.ts'
		]);
		expect(disagreements(['src/domain/*.ts'], ['src/*.ts'], ['src/index.ts', 'src/domain/a.ts'])).toEqual([
			'src/index.ts',
			'src/domain/a.ts'
		]);
		expect(disagreements(['src/*.ts'], ['src/*.ts'], ['src/index.ts'])).toEqual([]);
	});

	it('catches a Stryker list that uses a single star where nested files exist', () => {
		const nested = ['test/helpers/deep/nested.ts'];
		expect(disagreements(['test/helpers/*.ts'], ['test/helpers/*.ts'], nested)).toEqual(nested);
		expect(disagreements(['test/helpers/*.ts'], ['test/helpers/**/*.ts'], nested)).toEqual([]);
	});

	it('applies rules in order with the last match winning', () => {
		const rules = ['src/*.ts', '!src/entities/*.ts', 'src/entities/MarkdownError.ts', '!*.test.ts'];
		expect(selects(rules, 'src/entities/MarkdownError.ts', 'git')).toBe(true);
		expect(selects(rules, 'src/entities/t.ts', 'git')).toBe(false);
		expect(selects(rules, 'src/domain/a.test.ts', 'git')).toBe(false);
		expect(selects(rules, 'test/a.ts', 'git')).toBe(false);
	});

	it('ignores blank lines and comments in mutate-paths.txt', () => {
		expect(pathRules('# note\n\nsrc/*.ts\n!*.d.ts\n')).toEqual(['src/*.ts', '!*.d.ts']);
	});

	it('treats dots and other regex characters literally and anchors the pattern', () => {
		for (const style of ['git', 'minimatch'] as const) {
			expect(toRegex('a.ts', style).test('abts')).toBe(false);
			expect(toRegex('a.ts', style).test('xa.ts')).toBe(false);
			expect(toRegex('a.ts', style).test('a.tsx')).toBe(false);
			expect(toRegex('a+b.ts', style).test('a+b.ts')).toBe(true);
			expect(toRegex('a+b.ts', style).test('aab.ts')).toBe(false);
			expect(toRegex('(a)[b]{c}|d^$?.ts', style).test('(a)[b]{c}|d^$?.ts')).toBe(true);
			expect(toRegex('a\\b.ts', style).test('a\\b.ts')).toBe(true);
		}
	});

	it('models * as crossing / in git style only', () => {
		expect(toRegex('src/*.ts', 'git').test('src/a/b.ts')).toBe(true);
		expect(toRegex('src/*.ts', 'minimatch').test('src/a/b.ts')).toBe(false);
		expect(toRegex('src/*.ts', 'minimatch').test('src/b.ts')).toBe(true);
		expect(toRegex('src/**', 'minimatch').test('src/a/b.ts')).toBe(true);
		expect(toRegex('src/**/*.ts', 'minimatch').test('src/b.ts')).toBe(true);
		expect(toRegex('src/**/*.ts', 'minimatch').test('src/a/b/c.ts')).toBe(true);
		expect(toRegex('src/**/*.ts', 'minimatch').test('srcb.ts')).toBe(false);
		expect(toRegex('src/**/*.ts', 'git').test('src/a/b.ts')).toBe(true);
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
