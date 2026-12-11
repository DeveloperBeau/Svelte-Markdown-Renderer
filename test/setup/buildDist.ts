/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';

/** Builds a fresh dist/ so integration tests never see a stale one from another branch. */
export default function setup(): void {
	const root = join(import.meta.dirname, '..', '..');
	rmSync(join(root, 'dist'), { recursive: true, force: true });
	// On Windows npm is npm.cmd, which Node runs only through a shell.
	execFileSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
}
