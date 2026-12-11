/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');
const tmpRoot = join(root, 'test', '.tmp');
mkdirSync(tmpRoot, { recursive: true });
const made: string[] = [];
afterAll(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const git = (cwd: string, ...args: string[]) =>
	execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });

/** A scratch repo with the real script, the given mutate-paths.txt, and one commit per file set. */
function scratch(pathsText: string, base: Record<string, string>, change: Record<string, string>): string {
	const dir = mkdtempSync(join(tmpRoot, 'ranges-'));
	made.push(dir);
	mkdirSync(join(dir, '.github', 'scripts'), { recursive: true });
	copyFileSync(join(root, '.github/scripts/mutate-ranges.sh'), join(dir, '.github/scripts/mutate-ranges.sh'));
	writeFileSync(join(dir, '.github/mutate-paths.txt'), pathsText);
	git(dir, 'init', '-q', '-b', 'main');
	const write = (files: Record<string, string>) => {
		for (const [name, text] of Object.entries(files)) {
			mkdirSync(join(dir, name, '..'), { recursive: true });
			writeFileSync(join(dir, name), text);
		}
	};
	write(base);
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'base');
	write(change);
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'change');
	return dir;
}

const ranges = (dir: string) =>
	execFileSync('bash', ['.github/scripts/mutate-ranges.sh', 'HEAD~1'], { cwd: dir, encoding: 'utf8' }).trim();

// The script runs only in the Linux CI job; Windows has no dependable bash on PATH for execFile.
describe.skipIf(process.platform === 'win32')('mutate-ranges.sh', () => {
	it('prints ranges for the changed lines of selected files only', () => {
		const dir = scratch(
			'# comment\n\nsrc/*.ts\n!*.test.ts\n',
			{ 'src/a.ts': 'one\ntwo\nthree\n' },
			{ 'src/a.ts': 'one\nTWO\nthree\nfour\n', 'src/a.test.ts': 'x\n', 'README.md': 'x\n' }
		);
		expect(ranges(dir)).toBe('src/a.ts:2-2,src/a.ts:4-4');
	});

	it('lets a later plain line re-include a file an earlier exclusion removed', () => {
		const dir = scratch(
			'src/*.ts\n!src/entities/*.ts\nsrc/entities/MarkdownError.ts\n',
			{ 'src/index.ts': 'a\n' },
			{ 'src/entities/MarkdownError.ts': 'e\n', 'src/entities/types.ts': 't\n' }
		);
		expect(ranges(dir)).toBe('src/entities/MarkdownError.ts:1-1');
	});

	it('treats regex characters in a pattern literally', () => {
		const dir = scratch(
			'src/a+b.ts\nsrc/(x)[y]{z}|w^$?.ts\n',
			{ 'src/keep.ts': 'a\n' },
			{ 'src/a+b.ts': '1\n', 'src/aab.ts': '2\n', 'src/(x)[y]{z}|w^$?.ts': '3\n', 'src/x.ts': '4\n' }
		);
		expect(ranges(dir)).toBe('src/(x)[y]{z}|w^$?.ts:1-1,src/a+b.ts:1-1');
	});

	it('prints nothing when no selected file changed', () => {
		const dir = scratch('src/*.ts\n', { 'src/a.ts': 'a\n' }, { 'docs/x.md': 'x\n' });
		expect(ranges(dir)).toBe('');
	});

	it('prints nothing for a pure deletion', () => {
		const dir = scratch('src/*.ts\n', { 'src/a.ts': 'a\nb\n' }, { 'src/a.ts': 'a\n' });
		expect(ranges(dir)).toBe('');
	});
});
