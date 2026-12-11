/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const dir = join(import.meta.dirname, '..', '.github', 'workflows');
const read = (name: string) => readFileSync(join(dir, name), 'utf8');

describe('mutation report cleanup', () => {
	it('keeps the uploaded report for one day only', () => {
		const ci = read('ci.yml');
		const step = ci.slice(ci.indexOf('- name: Upload mutation report'));
		expect(step).toContain('name: mutation-report');
		expect(step).toMatch(/^\s+retention-days: 1$/m);
	});

	describe('remove-mutation-reports.yml', () => {
		const wf = read('remove-mutation-reports.yml');

		it('runs when a pull request closes', () => {
			expect(wf).toMatch(/pull_request:\s*\n\s+types: \[closed\]/);
		});

		it('has actions: write permission', () => {
			expect(wf).toMatch(/^\s+actions: write$/m);
		});

		it('deletes artifacts named mutation-report', () => {
			expect(wf).toContain('name=mutation-report');
			expect(wf).toContain('--paginate');
			expect(wf).toMatch(/-X DELETE/);
		});

		it('reads the branch from an env var, with no expression in the script', () => {
			expect(wf).toMatch(/HEAD_BRANCH: \$\{\{ github\.event\.pull_request\.head\.ref \}\}/);
			const run = wf.slice(wf.indexOf('run: |'));
			expect(run).not.toContain('${{');
			expect(run).toContain('env.HEAD_BRANCH');
		});

		it('only uses actions pinned to a full commit sha', () => {
			for (const name of readdirSync(dir).filter((f) => f.endsWith('.yml'))) {
				for (const m of read(name).matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)) {
					expect(m[1], `${name}: ${m[1]}`).toMatch(/@[0-9a-f]{40}$/);
				}
			}
		});
	});
});
