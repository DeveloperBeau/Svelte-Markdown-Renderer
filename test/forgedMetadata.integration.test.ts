/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { createServer } from 'vite';
import { afterEach, describe, expect, it } from 'vitest';
import { svelteMarkdown } from '../dist/index.js';
import { TMP_ROOT } from './helpers/renderGenerated.js';

const FIXED = 'Expected the metadata id of a file matched by include: ?metadata is only for included files.';

let dirs: string[] = [];

afterEach(async () => {
	await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
	dirs = [];
});

/** The URL Vite serves a metadata module id at: `\0` becomes `__x00__` under `/@id/`. */
const forged = (file: string) => `/@id/__x00__svelte-markdown-renderer:metadata:${file}.smr-metadata.js`;

describe('dev server: forged metadata ids', () => {
	it('answers every forged /@id/ request with one fixed error and never the file', { timeout: 30000 }, async () => {
		await mkdir(TMP_ROOT, { recursive: true });
		const dir = await realpath(await mkdtemp(join(TMP_ROOT, 'forged-')));
		dirs.push(dir);
		const root = join(dir, 'app');
		await mkdir(join(root, 'src', 'drafts'), { recursive: true });
		await mkdir(join(dir, 'secret'));
		await writeFile(join(root, 'src', 'post.md'), '---\ntitle: Public post\n---\nBody.\n');
		await writeFile(join(root, 'src', 'drafts', 'draft.md'), '---\ntitle: EXCLUDED-SECRET\n---\n');
		await writeFile(join(root, 'src', 'cfg.txt'), '---\npassword: TXT-SECRET\n---\n');
		await writeFile(join(dir, 'secret', 'draft.md'), '---\ntitle: OUTSIDE-SECRET\n---\n');
		const server = await createServer({
			root,
			configFile: false,
			logLevel: 'silent',
			server: { port: 0, strictPort: false, ws: false, fs: { strict: false } },
			plugins: [svelteMarkdown({ include: 'src/**/*.md', exclude: 'src/drafts/**' })]
		});
		try {
			await server.listen();
			const { port } = server.httpServer?.address() as AddressInfo;
			const get = async (path: string) => {
				const response = await fetch(`http://localhost:${port}${path}`);
				return { status: response.status, text: await response.text() };
			};
			for (const file of [
				join(dir, 'secret', 'draft.md'),
				join(root, 'src', 'drafts', 'draft.md'),
				join(root, 'src', 'cfg.txt'),
				join(dir, 'missing', 'nothing.md')
			]) {
				const { status, text } = await get(forged(file));
				expect(status, file).toBe(500);
				expect(text, file).toContain(FIXED);
				for (const leak of ['SECRET', 'ENOENT', 'password', 'no such file', file]) expect(text, file).not.toContain(leak);
			}
			const ok = await get(forged(join(root, 'src', 'post.md')));
			expect(ok.status).toBe(200);
			expect(ok.text).toContain('Public post');
		} finally {
			await server.close();
		}
	});
});
