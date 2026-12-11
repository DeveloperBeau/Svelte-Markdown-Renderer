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
		const start = ci.indexOf('- name: Upload mutation report');
		const rest = ci.slice(start + 1);
		const next = rest.search(/^\s+- name:/m);
		const step = next === -1 ? rest : rest.slice(0, next);
		expect(step).toContain('name: mutation-report');
		expect(step).toMatch(/^\s+retention-days: 1$/m);
	});

	describe('remove-mutation-reports.yml', () => {
		const wf = read('remove-mutation-reports.yml');

		it('runs when a pull request closes', () => {
			expect(wf).toMatch(/pull_request:\s*\n\s+types: \[closed\]/);
		});

		it('deletes artifacts named mutation-report', () => {
			expect(wf).toContain('name=mutation-report');
			expect(wf).toContain('.expired == false');
			expect(wf).toContain('--paginate');
			expect(wf).toMatch(/-X DELETE/);
		});

		it('has actions: write as its only permission', () => {
			const block = wf.match(/^permissions:\n((?:[ \t]+\S.*\n)+)/m)?.[1] ?? '';
			expect(block.trim().split('\n').map((l) => l.trim())).toEqual(['actions: write']);
		});

		it('never runs on pull_request_target', () => {
			expect(wf).not.toContain('pull_request_target');
		});

		it('skips fork pull requests', () => {
			expect(wf).toMatch(
				/^\s+if: github\.event\.pull_request\.head\.repo\.full_name == github\.repository$/m,
			);
		});

		it('only deletes artifacts of runs that belong to this pull request', () => {
			expect(wf).toMatch(/PR_NUMBER: \$\{\{ github\.event\.pull_request\.number \}\}/);
			expect(wf).toContain('.number == (env.PR_NUMBER | tonumber)');
			expect(wf).toContain('actions/runs/$run/artifacts');
		});

		it('fails the job when a call fails', () => {
			expect(wf).toContain('set -euo pipefail');
		});

		it('reads the branch from an env var, with no expression in the script', () => {
			expect(wf).toMatch(/HEAD_BRANCH: \$\{\{ github\.event\.pull_request\.head\.ref \}\}/);
			const run = wf.slice(wf.indexOf('run: |'));
			expect(run).not.toContain('${{');
			expect(run).toContain('"$HEAD_BRANCH"');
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

describe('windows job in ci.yml', () => {
	const ci = read('ci.yml');
	const job = ci.slice(ci.indexOf('\n  windows:'));

	it('exists and runs on windows-latest for pull requests', () => {
		expect(ci).toContain('\n  windows:\n');
		expect(job).toMatch(/^\s+runs-on: windows-latest$/m);
		expect(job).toMatch(/^\s+if: github\.event_name == 'pull_request'$/m);
	});

	it('installs without scripts on Node 24, then builds and runs the unit and integration tests', () => {
		const steps = ['run: npm ci --ignore-scripts', 'run: npm run build', 'run: npm test'];
		const at = steps.map((step) => job.indexOf(step));
		expect(at.every((index) => index > 0)).toBe(true);
		expect([...at].sort((a, b) => a - b)).toEqual(at);
		expect(job).toMatch(/^\s+node-version: 24$/m);
		expect(job).not.toContain('stryker');
		expect(job).not.toContain('coverage');
	});

	it('uses the same pinned checkout and setup-node as the Linux job', () => {
		const uses = (text: string) => [...text.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((m) => m[1]);
		const linux = uses(ci.slice(0, ci.indexOf('\n  windows:')));
		const windows = uses(job);
		expect(windows).toHaveLength(2);
		for (const action of windows) {
			expect(action).toMatch(/@[0-9a-f]{40}$/);
			expect(linux).toContain(action);
		}
	});
});

