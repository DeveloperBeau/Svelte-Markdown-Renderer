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

		it('can write actions and only read contents and pull requests', () => {
			const block = wf.match(/^permissions:\n((?:[ \t]+\S.*\n)+)/m)?.[1] ?? '';
			expect(block.trim().split('\n').map((l) => l.trim())).toEqual([
				'actions: write',
				'contents: read',
				'pull-requests: read',
			]);
		});

		it('never runs on pull_request_target', () => {
			expect(wf).not.toContain('pull_request_target');
		});

		it('skips fork pull requests', () => {
			expect(wf).toMatch(
				/^\s+if: github\.event\.pull_request\.head\.repo\.full_name == github\.repository$/m,
			);
		});

		it('lists the commits of this pull request, across every page', () => {
			expect(wf).toMatch(/PR_NUMBER: \$\{\{ github\.event\.pull_request\.number \}\}/);
			const call = wf.slice(wf.indexOf('shas=$('), wf.indexOf('for sha in'));
			expect(call).toContain('--paginate');
			expect(call).toContain('"repos/$GH_REPO/pulls/$PR_NUMBER/commits?per_page=100"');
			expect(call).toContain("--jq '.[].sha'");
		});

		it('finds runs by pull_request event and commit sha, not by the cleared pull_requests field', () => {
			const call = wf.slice(wf.indexOf('runs=$('), wf.indexOf('for run in'));
			expect(call).toContain('--paginate');
			expect(call).toContain('"repos/$GH_REPO/actions/runs"');
			expect(call).toContain('-f event=pull_request');
			expect(call).toContain('-f head_sha="$sha"');
			expect(wf).not.toContain('.pull_requests[]');
			expect(wf).toContain('actions/runs/$run/artifacts');
		});

		it('fails the job when a call fails', () => {
			expect(wf).toContain('set -euo pipefail');
		});

		it('reads the pull request number from an env var, with no expression in the script', () => {
			const run = wf.slice(wf.indexOf('run: |'));
			expect(run).not.toContain('${{');
			expect(run).toContain('$PR_NUMBER');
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

/** One job of ci.yml, from its key to the next job or the end of the file. */
function ciJob(ci: string, name: string): string {
	const start = ci.indexOf(`\n  ${name}:\n`);
	const rest = ci.slice(start + 1);
	const next = rest.slice(1).search(/^  [\w-]+:$/m);
	return next === -1 ? rest : rest.slice(0, next + 1);
}

const linuxUses = (ci: string) => [...ciJob(ci, 'test').matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((m) => m[1]);

describe('windows job in ci.yml', () => {
	const ci = read('ci.yml');
	const job = ciJob(ci, 'windows');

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
		const windows = [...job.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((m) => m[1]);
		expect(windows).toHaveLength(2);
		for (const action of windows) {
			expect(action).toMatch(/@[0-9a-f]{40}$/);
			expect(linuxUses(ci)).toContain(action);
		}
	});
});

describe('node-22 job in ci.yml', () => {
	const ci = read('ci.yml');
	const job = ciJob(ci, 'node-22');

	it('exists and runs on ubuntu-latest for every push and pull request', () => {
		expect(ci).toContain('\n  node-22:\n');
		expect(job).toMatch(/^\s+runs-on: ubuntu-latest$/m);
		expect(job).not.toMatch(/^\s+if:/m);
	});

	it('tests the oldest Node that engines allows', () => {
		const engines = (JSON.parse(readFileSync(join(dir, '..', '..', 'package.json'), 'utf8')) as { engines: { node: string } }).engines;
		expect(engines.node).toBe('>=22.12');
		expect(job).toMatch(/^\s+node-version: 22\.12$/m);
	});

	it('installs without scripts, then builds and runs the unit and integration tests', () => {
		const steps = ['run: npm ci --ignore-scripts', 'run: npm run build', 'run: npm test'];
		const at = steps.map((step) => job.indexOf(step));
		expect(at.every((index) => index > 0)).toBe(true);
		expect([...at].sort((a, b) => a - b)).toEqual(at);
		expect(job).not.toContain('stryker');
		expect(job).not.toContain('coverage');
	});

	it('uses the same pinned checkout and setup-node as the Linux job', () => {
		const uses = [...job.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((m) => m[1]);
		expect(uses).toHaveLength(2);
		for (const action of uses) {
			expect(action).toMatch(/@[0-9a-f]{40}$/);
			expect(linuxUses(ci)).toContain(action);
		}
	});
});

