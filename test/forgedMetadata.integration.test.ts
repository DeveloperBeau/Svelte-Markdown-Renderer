/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync } from 'node:fs';
import { request } from 'node:http';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { posix, sep } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { afterEach, describe, expect, it } from 'vitest';
import { svelteMarkdown, type MarkdownOptions } from '../dist/index.js';
import { TMP_ROOT } from './helpers/renderGenerated.js';

/** Paths as Vite writes ids: "/" separators on every platform, so they compare equal to ids and errors. */
const slash = (path: string) => path.split(sep).join('/');
const { join } = posix;

const FIXED = 'Expected the metadata id of a file matched by include: ?metadata is only for included files.';

let dirs: string[] = [];

afterEach(async () => {
	await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
	dirs = [];
});

/** The URL Vite serves a metadata module id at: `\0` becomes `__x00__` under `/@id/`. */
/** The URL Vite serves an absolute path at: `/@fs/` and the path, which on Windows starts with its drive letter. */
/** A folder link: a junction on Windows, which needs no extra privilege there. */
const LINK = process.platform === 'win32' ? 'junction' : 'dir';

const fsUrl = (file: string) => `/@fs${file.startsWith('/') ? '' : '/'}${file}`;

const forged = (file: string) => `/@id/__x00__svelte-markdown-renderer:metadata:${file}.smr-metadata.js`;

/**
 * GETs `path` exactly as written: node:http sends it unchanged, so "//", "." and ".." segments reach the server,
 * where fetch would normalise them away.
 */
function raw(port: number, path: string): Promise<{ status: number; text: string }> {
	return new Promise((done, fail) => {
		const req = request({ host: 'localhost', port, path, method: 'GET' }, (response) => {
			let text = '';
			response.setEncoding('utf8');
			response.on('data', (chunk: string) => (text += chunk));
			response.on('end', () => done({ status: response.statusCode ?? 0, text }));
		});
		req.on('error', fail);
		req.end();
	});
}

/** A project with an included post, an excluded draft and a secret post outside the root. */
async function project(): Promise<{ dir: string; root: string }> {
	await mkdir(TMP_ROOT, { recursive: true });
	const dir = slash(await realpath(await mkdtemp(join(slash(TMP_ROOT), 'forged-'))));
	dirs.push(dir);
	const root = join(dir, 'app');
	await mkdir(join(root, 'src', 'drafts'), { recursive: true });
	await mkdir(join(dir, 'secret'));
	await writeFile(join(root, 'src', 'post.md'), '---\ntitle: Public post\n---\nBody.\n');
	await writeFile(join(root, 'src', 'drafts', 'draft.md'), '---\ntitle: EXCLUDED-SECRET\n---\n');
	await writeFile(join(root, 'src', 'cfg.txt'), '---\npassword: TXT-SECRET\n---\n');
	await writeFile(join(dir, 'secret', 'draft.md'), '---\ntitle: OUTSIDE-SECRET\napi_key: KEY-123\n---\n');
	return { dir, root };
}

/** Runs `body` against a dev server for `root` on a free port, closing the server afterwards. */
async function withServer(
	root: string,
	body: (port: number) => Promise<void>,
	preserveSymlinks = false,
	options: MarkdownOptions = { include: 'src/**/*.md', exclude: 'src/drafts/**' }
): Promise<void> {
	const server: ViteDevServer = await createServer({
		root,
		configFile: false,
		logLevel: 'silent',
		resolve: { preserveSymlinks },
		server: { port: 0, strictPort: false, ws: false },
		plugins: [svelteMarkdown(options)]
	});
	try {
		await server.listen();
		await body((server.httpServer?.address() as AddressInfo).port);
	} finally {
		await server.close();
	}
}

/** Asserts a response is the fixed refusal and holds no secret, read error, path or code frame. */
function refused(response: { status: number; text: string }, path: string, what: string): void {
	expect(response.status, what).toBe(500);
	expect(response.text, what).toContain(FIXED);
	for (const leak of ['SECRET', 'KEY-123', 'title:', 'ENOENT', 'no such file', 'password', ' | ', path, path.split('/').join('\\')]) {
		expect(response.text, `${what} leaks ${leak}`).not.toContain(leak);
	}
}

describe('dev server: requests built to get around the gate', () => {
	it('refuses doubled slashes, /@fs/ paths, excluded drafts and missing included files alike', { timeout: 30000 }, async () => {
		const { dir, root } = await project();
		await withServer(root, async (port) => {
			const doubled = `${root}/src//drafts/draft.md`;
			refused(await raw(port, forged(doubled)), doubled, '/@id/ with src//drafts');
			const dotted = `${root}/src/x/../drafts/draft.md`;
			refused(await raw(port, forged(dotted)), dotted, '/@id/ with ..');
			refused(await raw(port, '/src/drafts/draft.md?metadata&import'), 'draft.md', 'excluded draft by URL');
			refused(await raw(port, '/src//drafts/draft.md?metadata&import'), 'draft.md', 'excluded draft by URL with //');
			const gone = join(root, 'src', 'gone.md');
			refused(await raw(port, forged(gone)), gone, 'missing included file');
			const outside = join(dir, 'secret', 'draft.md');
			const missing = join(dir, 'secret', 'missing.md');
			const existing = await raw(port, `${fsUrl(outside)}?metadata&import`);
			const absent = await raw(port, `${fsUrl(missing)}?metadata&import`);
			refused(existing, outside, '/@fs/ outside the root');
			refused(absent, missing, '/@fs/ missing outside the root');
			expect(existing.text.split(outside).join('<path>')).toBe(absent.text.split(missing).join('<path>'));
			const ok = await raw(port, '/src/post.md?metadata&import');
			expect(ok.status).toBe(200);
			expect(ok.text).toContain('Public post');
		});
	});
});

/** Whether the filesystem under `dir` finds a file by a name that differs only in letter case. */
async function caseInsensitive(dir: string): Promise<boolean> {
	await writeFile(join(dir, 'CaseProbe.txt'), '');
	return existsSync(join(dir, 'caseprobe.txt'));
}

describe('dev server: letter-case aliases', () => {
	it('refuses a case alias of an excluded draft, which a case-insensitive filesystem would read', { timeout: 30000 }, async (ctx) => {
		const { root } = await project();
		// On a case-sensitive filesystem the alias names no file, so there is no bypass to show.
		if (!(await caseInsensitive(root))) ctx.skip('the test filesystem is case-sensitive, so a case alias names no file');
		await withServer(root, async (port) => {
			refused(await raw(port, '/src/Drafts/draft.md?metadata&import'), 'draft.md', 'case alias by URL');
			const alias = `${root}/src/DRAFTS/draft.md`;
			refused(await raw(port, forged(alias)), alias, '/@id/ case alias');
			const post = `${root}/src/POST.md`;
			refused(await raw(port, forged(post)), post, '/@id/ case alias of an included post');
			const ok = await raw(port, forged(`${root}/src/post.md`));
			expect(ok.status).toBe(200);
		});
	});
});

describe('dev server: posts in a symlinked folder', () => {
	it('loads them by default, since Vite resolves ids to real paths', { timeout: 30000 }, async () => {
		const { root } = await project();
		await mkdir(join(root, 'src', 'real'));
		await writeFile(join(root, 'src', 'real', 'linked.md'), '---\ntitle: Linked post\n---\n');
		await symlink(join(root, 'src', 'real'), join(root, 'src', 'link'), LINK);
		await withServer(root, async (port) => {
			const ok = await raw(port, '/src/link/linked.md?metadata&import');
			expect(ok.status).toBe(200);
			expect(ok.text).toContain('Linked post');
		});
	});

	it('refuses them on purpose with resolve.preserveSymlinks on, since the id is then not the real path', { timeout: 30000 }, async () => {
		const { root } = await project();
		await mkdir(join(root, 'src', 'real'));
		await writeFile(join(root, 'src', 'real', 'linked.md'), '---\ntitle: Linked post\n---\n');
		await symlink(join(root, 'src', 'real'), join(root, 'src', 'link'), LINK);
		await withServer(
			root,
			async (port) => {
				refused(await raw(port, '/src/link/linked.md?metadata&import'), 'linked.md', 'symlinked post with preserveSymlinks');
				expect((await raw(port, '/src/real/linked.md?metadata&import')).status).toBe(200);
			},
			true
		);
	});
});

describe('dev server: server.fs.allow', () => {
	it('refuses ?metadata for a file outside fs.allow even when include matches it, as Vite refuses the file itself', { timeout: 30000 }, async () => {
		const { dir, root } = await project();
		// A package.json makes app/ the workspace root, so Vite's default fs.allow is app/ and secret/ lies outside it.
		await writeFile(join(root, 'package.json'), '{ "name": "app", "private": true }');
		const outside = join(dir, 'secret', 'draft.md');
		const missing = join(dir, 'secret', 'missing.md');
		await withServer(
			root,
			async (port) => {
				// Plain Vite refuses the file itself: the boundary this plugin must keep.
				expect((await raw(port, fsUrl(outside))).status).toBe(403);
				const viaFs = await raw(port, `${fsUrl(outside)}?metadata&import`);
				refused(viaFs, outside, '/@fs/ outside fs.allow');
				const dotted = `${root}/../secret/draft.md`;
				refused(await raw(port, `${fsUrl(dotted)}?metadata&import`), outside, '/@fs/<root>/../ outside fs.allow');
				refused(await raw(port, forged(outside)), outside, '/@id/ outside fs.allow');
				// The same response as for a file that does not exist, so it is no existence oracle.
				const absent = await raw(port, `${fsUrl(missing)}?metadata&import`);
				expect(viaFs.text.split(outside).join('<path>')).toBe(absent.text.split(missing).join('<path>'));
				const ok = await raw(port, '/src/post.md?metadata&import');
				expect(ok.status).toBe(200);
				expect(ok.text).toContain('Public post');
			},
			false,
			{ include: '**/*.md' }
		);
	});
});

describe('dev server: forged metadata ids', () => {
	it('answers every forged /@id/ request with one fixed error and never the file', { timeout: 30000 }, async () => {
		await mkdir(TMP_ROOT, { recursive: true });
		const dir = slash(await realpath(await mkdtemp(join(slash(TMP_ROOT), 'forged-'))));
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
