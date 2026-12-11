/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { posix, resolve, sep } from 'node:path';
import type { Plugin, ResolvedConfig, Rollup } from 'vite';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarkdownError } from '../src/entities/MarkdownError.js';
import type { MarkdownOptions } from '../src/entities/options.js';
import { metadataId, rethrow, sameFile, svelteMarkdown, toRollupError } from '../src/infrastructure/vitePlugin.js';

/** Vite's fs.allow check as the plugin sees it: by default every file is allowed, so tests need no server config. */
const allow = vi.hoisted(() => ({ check: (_config: unknown, _file: string): boolean => true, calls: [] as unknown[][] }));
vi.mock('vite', async (original) => ({
	...(await original<object>()),
	isFileLoadingAllowed: (config: unknown, file: string) => {
		allow.calls.push([config, file]);
		return allow.check(config, file);
	}
}));

/** The realpath the plugin sees: by default each path is its own real path, so tests need no real files. */
const real = vi.hoisted(() => ({ native: (file: string): string => file }));
vi.mock('node:fs', async (original) => ({
	...(await original<object>()),
	realpathSync: { native: (file: string) => real.native(file) }
}));

/** Paths as Vite writes ids: "/" separators on every platform. */
const slash = (path: string) => path.split(sep).join('/');
const { dirname, join } = posix;
/** An absolute root as Vite would give it: /proj, or a drive-letter path such as D:/proj on Windows. */
const ROOT = slash(resolve('/proj'));
const PREFIX = '\0svelte-markdown-renderer:metadata:';

const FORGED = {
	message: '<metadata>:1:1: Expected the metadata id of a file matched by include: ?metadata is only for included files.',
	id: '<metadata>',
	loc: { file: '<metadata>', line: 1, column: 0 }
};

type Handler = (this: unknown, ...args: unknown[]) => unknown;
type Hook = { filter?: unknown; handler: Handler };

/** A minimal plugin context: `error` throws what it is given, `resolve` resolves against the importer's folder. */
function context(over: Record<string, unknown> = {}) {
	return {
		error(error: unknown): never {
			throw error;
		},
		async resolve(source: string, importer: string | undefined) {
			return { id: join(dirname(importer ?? `${ROOT}/x`), source) };
		},
		addWatchFile: vi.fn(),
		...over
	};
}

/** The plugin, configured with `root` unless `root` is null. */
function plugin(options: MarkdownOptions, root: string | null = ROOT): Plugin {
	const made = svelteMarkdown(options);
	if (root !== null) (made.configResolved as (config: ResolvedConfig) => void)({ root } as ResolvedConfig);
	return made;
}

function hook(made: Plugin, name: 'resolveId' | 'load' | 'transform'): Hook {
	return made[name] as unknown as Hook;
}

function transform(made: Plugin, code: string, id: string, ctx = context()): unknown {
	return hook(made, 'transform').handler.call(ctx, code, id);
}

async function resolveId(made: Plugin, source: string, importer = `${ROOT}/src/index.ts`, ctx = context()): Promise<unknown> {
	return hook(made, 'resolveId').handler.call(ctx, source, importer, {});
}

async function rejection(run: () => unknown): Promise<unknown> {
	try {
		await run();
	} catch (error) {
		return error;
	}
	throw new Error('Expected a throw, but nothing was thrown.');
}

const compiled = (result: unknown) => (result as { code: string }).code;

describe('svelteMarkdown: the plugin object', () => {
	it('is named, runs before other plugins and declares its hook filters', () => {
		const made = svelteMarkdown({ include: '**/*.md' });
		expect(made.name).toBe('svelte-markdown-renderer');
		expect(made.enforce).toBe('pre');
		expect(hook(made, 'transform').filter).toEqual({ id: { include: /\.md$/, exclude: [/\?/, /^\0/] } });
		expect(hook(made, 'resolveId').filter).toEqual({ id: /\.md\?metadata$/ });
		expect(hook(made, 'load').filter).toEqual({ id: /^\0svelte-markdown-renderer:metadata:/ });
	});

	it('validates the options when it is made', () => {
		expect(() => svelteMarkdown({ include: 'a', headingLevels: { min: 4, max: 2 } })).toThrow(MarkdownError);
		expect(() => svelteMarkdown({ include: 'a', components: { note: { from: './n.js' } } })).toThrow(
			expect.objectContaining({ file: '<options>', line: 1, column: 1 })
		);
	});

	it('names the metadata module after the file', () => {
		expect(metadataId('/a/post.md')).toBe(`${PREFIX}/a/post.md.smr-metadata.js`);
	});
});

describe('svelteMarkdown: include', () => {
	it('matches an absolute id with "**/*.md" and with "src/**/*.md" resolved against the root', () => {
		for (const include of ['**/*.md', 'src/**/*.md']) {
			expect(compiled(transform(plugin({ include }), '## Hi', `${ROOT}/src/a/b.md`))).toContain('<h2>{"Hi"}</h2>');
		}
	});

	it('resolves globs against the working folder before Vite resolves the config', () => {
		const made = plugin({ include: 'src/**/*.md' }, null);
		expect(compiled(transform(made, 'a', join(slash(process.cwd()), 'src', 'x.md')))).toContain('<p>{"a"}</p>');
		expect(() => transform(made, 'a', `${ROOT}/src/x.md`)).toThrow(/not in include/);
	});

	it('applies exclude, for patterns and for a predicate', () => {
		for (const include of ['**/*.md', (id: string) => id.endsWith('.md')]) {
			const made = plugin({ include, exclude: ['src/drafts/**'] });
			expect(() => transform(made, 'a', `${ROOT}/src/drafts/x.md`)).toThrow(/not in include/);
			expect(compiled(transform(made, 'a', `${ROOT}/src/x.md`))).toContain('<p>{"a"}</p>');
		}
	});

	it('gives a predicate the absolute id and treats only true as a match', () => {
		const seen: string[] = [];
		const include = (id: string) => {
			seen.push(id);
			return id.includes('/posts/') ? true : (1 as unknown as boolean);
		};
		const made = plugin({ include });
		expect(compiled(transform(made, 'a', `${ROOT}/posts/a.md`))).toContain('<p>{"a"}</p>');
		expect(() => transform(made, 'a', `${ROOT}/other/a.md`)).toThrow(/not in include/);
		expect(seen).toEqual([`${ROOT}/posts/a.md`, `${ROOT}/other/a.md`]);
	});

	it('turns a throwing predicate into a MarkdownError naming the id', () => {
		const made = plugin({
			include: () => {
				throw new TypeError('bad predicate');
			}
		});
		expect(() => transform(made, 'a', `${ROOT}/a.md`)).toThrow(
			expect.objectContaining({
				id: `${ROOT}/a.md`,
				loc: { file: `${ROOT}/a.md`, line: 1, column: 0 },
				message: `${ROOT}/a.md:1:1: Expected the include predicate to decide on this file, but it threw: bad predicate`,
				frame: '1 | a\n  | ^'
			})
		);
	});
});

describe('svelteMarkdown: transform', () => {
	const made = plugin({ include: '**/*.md' });

	it.each([
		`${ROOT}/x.md?svelte&type=style&lang.css`,
		`${ROOT}/x.md?raw`,
		`${ROOT}/x.svelte`,
		`${ROOT}/x.svelte?x.md`,
		`${ROOT}/x.md.js`,
		`\0${ROOT}/x.md`,
		`${PREFIX}${ROOT}/x.md.smr-metadata.js`
	])('returns null for %j', (id) => {
		expect(transform(made, '<div>', id)).toBeNull();
	});

	it('returns the compiled code with an empty source map', () => {
		const result = transform(made, 'a', `${ROOT}/x.md`) as { code: string; map: unknown };
		expect(result.map).toEqual({ mappings: '' });
		expect(result.code.startsWith('<svelte:options runes={true} />\n')).toBe(true);
	});

	const notIncluded = (id: string, frame: string) => ({
		message: `${id}:1:1: Expected a .md file matched by include, but this one is not in include; add it to include, or import it with a query such as ?raw.`,
		id,
		loc: { file: id, line: 1, column: 0 },
		frame
	});

	it('throws "not in include", naming the file with a frame, for a query-less .md outside include', () => {
		const error = rejection(() => transform(plugin({ include: 'src/**/*.md' }), '# raw', `${ROOT}/README.md`));
		return expect(error).resolves.toEqual(notIncluded(`${ROOT}/README.md`, '1 | # raw\n  | ^'));
	});

	it.each([`${ROOT}/src//drafts/x.md`, `${ROOT}/src/./x.md`, `${ROOT}/src/drafts/../x.md`, 'src/x.md', `${ROOT}/src/x#.md`])(
		'refuses the id %j, which is not absolute and normalised, even when include would match it',
		async (id) => {
			const made = plugin({ include: 'src/**/*.md', exclude: 'src/drafts/**' });
			expect(await rejection(() => transform(made, 'a', id))).toEqual(notIncluded(id, '1 | a\n  | ^'));
		}
	);

	it('maps a compile error to a 0-based column, a frame and a message starting with file:line:column', async () => {
		const id = `${ROOT}/src/post.md`;
		const error = await rejection(() => transform(made, '---\ntitle: x\n---\nText [a](javascript:x)', id));
		expect(error).toEqual({
			message: `${id}:4:6: Expected a relative URL or one with the scheme http, https or mailto, with no "\\" and not starting with "//", but found "javascript:x".`,
			id,
			loc: { file: id, line: 4, column: 5 },
			frame: '2 | title: x\n3 | ---\n4 | Text [a](javascript:x)\n  |      ^'
		});
	});
});

describe('svelteMarkdown: the metadata module', () => {
	let dir = '';

	beforeAll(async () => {
		dir = slash(await realpath(await mkdtemp(join(slash(tmpdir()), 'smr-plugin-'))));
		await mkdir(join(dir, 'src', 'a'), { recursive: true });
		await writeFile(join(dir, 'src', 'a', 'post.md'), '---\ntitle: "Post"\n---\n## Body <not parsed\n');
		await writeFile(join(dir, 'src', 'a', 'bad.md'), '---\ntitle "x"\n---\n');
	});

	afterAll(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	it('resolves an exact ?metadata on an included file to the virtual id', async () => {
		const made = plugin({ include: 'src/**/*.md' }, dir);
		const importer = join(dir, 'src', 'index.ts');
		expect(await resolveId(made, './a/post.md?metadata', importer)).toBe(`${PREFIX}${dir}/src/a/post.md.smr-metadata.js`);
	});

	it('passes the importer to Vite with skipSelf', async () => {
		const made = plugin({ include: '**/*.md' });
		const resolve_ = vi.fn(async () => ({ id: `${ROOT}/p.md` }));
		await resolveId(made, '$lib/p.md?metadata', `${ROOT}/i.ts`, context({ resolve: resolve_ }));
		expect(resolve_).toHaveBeenCalledWith('$lib/p.md', `${ROOT}/i.ts`, { skipSelf: true });
	});

	it('throws the fixed error, naming no path, for a ?metadata request outside include', async () => {
		const made = plugin({ include: 'src/posts/**/*.md' });
		expect(await rejection(() => resolveId(made, './a/post.md?metadata'))).toEqual(FORGED);
	});

	it.each([`${ROOT}/src//drafts/d.md`, `${ROOT}/src/drafts/../drafts/d.md`, `${ROOT}/src/./drafts/d.md`, 'src/posts/a.md'])(
		'throws the fixed error when Vite resolves a ?metadata request to %j',
		async (id) => {
			const made = plugin({ include: 'src/**/*.md', exclude: 'src/drafts/**' });
			expect(await rejection(() => resolveId(made, './x.md?metadata', `${ROOT}/i.ts`, context({ resolve: async () => ({ id }) })))).toEqual(FORGED);
		}
	);

	it.each(['./a/post.md', './a/post.md?raw', './a/post.md?metadata&x', './a/post.md?metadata#h', './a/post.ts?metadata', './a?metadata', './a.md?raw/post.md?metadata'])(
		'leaves %j to other resolvers',
		async (source) => {
			expect(await resolveId(plugin({ include: '**/*.md' }), source)).toBeNull();
		}
	);

	it.each([
		['a case alias', (file: string) => file.toLowerCase()],
		// With resolve.preserveSymlinks on, Vite keeps the symlink path in the id; such posts are refused on purpose.
		['the target of a symlink the id goes through (preserveSymlinks)', () => `${ROOT}/real/post.md`],
	])('throws the fixed error from resolveId and load when the real path is %s', async (_, native) => {
		const made = plugin({ include: 'src/**/*.md', exclude: 'src/drafts/**' });
		const file = `${ROOT}/src/Drafts/post.md`;
		real.native = native;
		try {
			expect(await rejection(() => resolveId(made, './x.md?metadata', `${ROOT}/i.ts`, context({ resolve: async () => ({ id: file }) })))).toEqual(
				FORGED
			);
			const ctx = context();
			expect(await rejection(() => hook(made, 'load').handler.call(ctx, metadataId(file)))).toEqual(FORGED);
			expect(ctx.addWatchFile).not.toHaveBeenCalled();
		} finally {
			real.native = (path: string) => path;
		}
	});

	it('refuses a real path whose first folder differs in case, since only a drive letter may', async () => {
		const made = plugin({ include: '**/*.md' });
		real.native = (file: string) => file.replace(ROOT, ROOT.toUpperCase());
		try {
			// Only a drive letter may differ in case: PROJ is another folder, so it is refused.
			expect(await rejection(() => hook(made, 'load').handler.call(context(), metadataId(`${ROOT}/a.md`)))).toEqual(FORGED);
		} finally {
			real.native = (path: string) => path;
		}
	});

	it('throws the fixed error from resolveId and load when realpath throws, as for a missing file', async () => {
		const made = plugin({ include: 'src/**/*.md' });
		real.native = () => {
			throw new Error('ENOENT: /proj/src/a.md');
		};
		try {
			const id = `${ROOT}/src/a.md`;
			expect(await rejection(() => resolveId(made, './a.md?metadata', `${ROOT}/src/i.ts`))).toEqual(FORGED);
			expect(await rejection(() => hook(made, 'load').handler.call(context(), metadataId(id)))).toEqual(FORGED);
		} finally {
			real.native = (path: string) => path;
		}
	});

	it('throws the fixed error when Vite can not resolve the file, as for one that exists', async () => {
		const made = plugin({ include: '**/*.md' });
		expect(await rejection(() => resolveId(made, './gone.md?metadata', `${ROOT}/i.ts`, context({ resolve: async () => null })))).toEqual(FORGED);
	});

	it('loads only the metadata export and watches the file', async () => {
		const made = plugin({ include: 'src/**/*.md' }, dir);
		const file = join(dir, 'src', 'a', 'post.md');
		const ctx = context();
		expect(await hook(made, 'load').handler.call(ctx, metadataId(file))).toBe('export const metadata = {"title":"Post"};');
		expect(ctx.addWatchFile).toHaveBeenCalledWith(file);
		expect(transform(made, 'x', metadataId(file))).toBeNull();
	});

	it('maps a frontmatter error in the metadata module', async () => {
		const made = plugin({ include: 'src/**/*.md' }, dir);
		const file = join(dir, 'src', 'a', 'bad.md');
		const error = await rejection(() => hook(made, 'load').handler.call(context(), metadataId(file)));
		expect(error).toEqual({
			message: `${file}:2:1: Expected "key: value" in the frontmatter.`,
			id: file,
			loc: { file, line: 2, column: 0 },
			frame: '1 | ---\n2 | title "x"\n  | ^'
		});
	});


	it('refuses a forged id for any file that is not an included .md file, without reading or watching it', async () => {
		await writeFile(join(dir, 'secret.md'), '---\ntitle: Secret\n---\n');
		await writeFile(join(dir, 'src', 'cfg.txt'), '---\npassword hunter2\n---\n');
		await mkdir(join(dir, 'src', 'drafts'), { recursive: true });
		await writeFile(join(dir, 'src', 'drafts', 'd.md'), '---\ntitle: Draft\n---\n');
		const made = plugin({ include: 'src/**/*.md', exclude: 'src/drafts/**' }, dir);
		for (const file of [
			join(dir, 'secret.md'),
			join(dir, 'src', 'cfg.txt'),
			join(dir, 'src', 'drafts', 'd.md'),
			join(dir, 'missing', 'x.md'),
			`${join(dir, 'src', 'a', 'post.md')}?raw.md`,
			`${join(dir, 'src', 'a', 'post.md')}#x.md`,
			`${join(dir, 'src', 'a', 'post')}\0.md`,
			`\0${join(dir, 'src', 'a', 'post.md')}`,
			`${dir}/src//drafts/d.md`,
			`${dir}/src/a/../drafts/d.md`,
			`${dir}/src/./drafts/d.md`,
			`${dir}/src/a/post.MD`,
			'src/a/post.md'
		]) {
			const ctx = context();
			expect(await rejection(() => hook(made, 'load').handler.call(ctx, metadataId(file))), file).toEqual(FORGED);
			expect(ctx.addWatchFile).not.toHaveBeenCalled();
		}
	});

	it('refuses a forged id when the include predicate throws', async () => {
		const made = plugin({
			include: () => {
				throw new Error('no');
			}
		});
		expect(await rejection(() => hook(made, 'load').handler.call(context(), metadataId(`${ROOT}/src/a.md`)))).toEqual(FORGED);
	});

	it('gives the fixed error, not ENOENT or the path, when an included file can not be read', async () => {
		const made = plugin({ include: 'src/**/*.md' }, dir);
		const ctx = context();
		expect(await rejection(() => hook(made, 'load').handler.call(ctx, metadataId(join(dir, 'src', 'gone.md'))))).toEqual(FORGED);
		expect(ctx.addWatchFile).not.toHaveBeenCalled();
	});

	it('loads nothing for other ids', async () => {
		const made = plugin({ include: '**/*.md' });
		for (const id of [`${ROOT}/a.md`, `${PREFIX}${ROOT}/a.md`, `\0other:${ROOT}/a.md.smr-metadata.js`]) {
			expect(await hook(made, 'load').handler.call(context(), id)).toBeNull();
		}
	});
});

describe('svelteMarkdown: hotUpdate', () => {
	const file = `${ROOT}/src/post.md`;
	const own = { id: file };
	const metadata = { id: metadataId(file) };

	function graph(found: unknown) {
		return { getModuleById: vi.fn(() => found), invalidateModule: vi.fn() };
	}

	function hot(made: Plugin, ctx: { file: string; timestamp?: number; modules?: unknown[] }, moduleGraph: ReturnType<typeof graph>) {
		const run = made.hotUpdate as (this: unknown, options: unknown) => unknown;
		return run.call({ environment: { moduleGraph } }, { timestamp: 7, modules: [own], ...ctx });
	}

	it('invalidates the metadata module of an included file and adds it to the update', () => {
		const moduleGraph = graph(metadata);
		expect(hot(plugin({ include: 'src/**/*.md' }), { file }, moduleGraph)).toEqual([own, metadata]);
		expect(moduleGraph.getModuleById).toHaveBeenCalledWith(metadataId(file));
		expect(moduleGraph.invalidateModule).toHaveBeenCalledWith(metadata, new Set(), 7, true);
	});

	it('leaves the update alone when no metadata module is loaded', () => {
		const moduleGraph = graph(undefined);
		expect(hot(plugin({ include: 'src/**/*.md' }), { file }, moduleGraph)).toBeUndefined();
		expect(moduleGraph.invalidateModule).not.toHaveBeenCalled();
	});

	it('skips a file when the include predicate throws, leaving the update alone', () => {
		const made = plugin({
			include: () => {
				throw new Error('no');
			}
		});
		const moduleGraph = graph(metadata);
		expect(hot(made, { file }, moduleGraph)).toBeUndefined();
		expect(moduleGraph.getModuleById).not.toHaveBeenCalled();
	});

	it('ignores files that are not included .md files, without calling a predicate for them', () => {
		const include = vi.fn((id: string) => id.includes('/src/'));
		const made = plugin({ include });
		for (const other of [`${ROOT}/src/a.ts`, `${ROOT}/other/post.md`]) {
			const moduleGraph = graph(metadata);
			expect(hot(made, { file: other }, moduleGraph)).toBeUndefined();
			expect(moduleGraph.getModuleById).not.toHaveBeenCalled();
		}
		expect(include.mock.calls).toEqual([[`${ROOT}/other/post.md`]]);
	});
});

describe('toRollupError and rethrow', () => {
	it('gives a 0-based column, the message with the 1-based position first, and a frame for the same file', () => {
		const error = new MarkdownError('/a.md', 2, 3, 'Expected x.');
		expect(toRollupError(error, '/a.md', 'one\ntwo')).toEqual({
			message: '/a.md:2:3: Expected x.',
			id: '/a.md',
			loc: { file: '/a.md', line: 2, column: 2 },
			frame: '1 | one\n2 | two\n  |   ^'
		});
	});

	it('leaves out the frame without a source, or when the error names another file', () => {
		const error = new MarkdownError('<options>', 1, 1, 'Expected y.');
		expect(toRollupError(error, '/a.md', 'one')).toEqual({
			message: '<options>:1:1: Expected y.',
			id: '/a.md',
			loc: { file: '<options>', line: 1, column: 0 }
		});
		expect(toRollupError(new MarkdownError('/a.md', 1, 1, 'z'), '/a.md', null)).not.toHaveProperty('frame');
	});

	it('reports a MarkdownError through the context and rethrows anything else unchanged', () => {
		const ctx = { error: vi.fn((value: Rollup.RollupError): never => { throw value; }) };
		const other = new RangeError('r');
		expect(() => rethrow(ctx, other, '/a.md', 'x')).toThrow(other);
		expect(ctx.error).not.toHaveBeenCalled();
		const foreign = Object.assign(new Error('m'), { name: 'MarkdownError', file: '/a.md', line: 1, column: 1 });
		expect(() => rethrow(ctx, foreign, '/a.md', 'x')).toThrow(expect.objectContaining({ message: '/a.md:1:1: m' }));
		expect(ctx.error).toHaveBeenCalledTimes(1);
	});
});

describe('sameFile', () => {
	it.each([
		['C:/proj/src/a.md', 'C:/proj/src/a.md'],
		['c:/proj/src/a.md', 'C:/proj/src/a.md'],
		['C:/proj/src/a.md', 'c:/proj/src/a.md'],
		['/proj/src/a.md', '/proj/src/a.md']
	])('accepts real path %j for id %j', (real_, file) => {
		expect(sameFile(real_, file)).toBe(true);
	});

	it.each([
		['C:/proj/drafts/a.md', 'C:/proj/Drafts/a.md'],
		['c:/proj/drafts/a.md', 'C:/proj/DRAFTS/a.md'],
		['D:/proj/src/a.md', 'C:/proj/src/a.md'],
		['/proj/real/a.md', '/proj/link/a.md'],
		['/Proj/src/a.md', '/proj/src/a.md'],
		['C:/proj/src/a.md', 'C:/proj/src/a.MD'],
		// Only a leading drive letter is upper-cased, never a letter and colon later in the path.
		['/proj/a:b.md', '/proj/A:b.md']
	])('refuses real path %j for id %j', (real_, file) => {
		expect(sameFile(real_, file)).toBe(false);
	});

	it('reads the platform separator in the real path as "/", and a backslash elsewhere as part of a name', () => {
		// On Windows "\\" separates folders, so this is the same file; elsewhere it is a character in one long name.
		expect(sameFile('C:\\proj\\a.md', 'C:/proj/a.md')).toBe(sep === '\\');
		expect(sameFile(`${ROOT}/a.md`.split('/').join(sep), `${ROOT}/a.md`)).toBe(true);
	});
});

describe('svelteMarkdown: server.fs.allow on the metadata route', () => {
	const file = `${ROOT}/src/a.md`;
	const reset = () => {
		allow.check = () => true;
		allow.calls.length = 0;
		real.native = (path: string) => path;
	};
	beforeEach(reset);

	it('refuses in resolveId and load, without reading or watching, when Vite would not serve the file', async () => {
		const made = plugin({ include: '**/*.md' });
		allow.check = () => false;
		try {
			expect(await rejection(() => resolveId(made, './a.md?metadata', `${ROOT}/src/i.ts`))).toEqual(FORGED);
			const ctx = context();
			expect(await rejection(() => hook(made, 'load').handler.call(ctx, metadataId(file)))).toEqual(FORGED);
			expect(ctx.addWatchFile).not.toHaveBeenCalled();
			expect(allow.calls.map(([, path]) => path)).toEqual([file, file]);
		} finally {
			reset();
		}
	});

	it("asks with the hook's environment config, or the resolved config when the context has no environment", async () => {
		const resolved = { root: ROOT, command: 'serve' } as ResolvedConfig;
		const made = svelteMarkdown({ include: '**/*.md' });
		(made.configResolved as (config: ResolvedConfig) => void)(resolved);
		const environment = { config: { root: ROOT, command: 'serve' } };
		try {
			await resolveId(made, './a.md?metadata', `${ROOT}/src/i.ts`, context({ environment }));
			await resolveId(made, './a.md?metadata', `${ROOT}/src/i.ts`);
			expect(allow.calls.map(([config]) => config)).toEqual([environment.config, resolved]);
			expect(allow.calls[0]?.[0]).toBe(environment.config);
			expect(allow.calls[1]?.[0]).toBe(resolved);
		} finally {
			reset();
		}
	});

	it('skips the check in a build, where Vite serves nothing and applies no fs.allow', async () => {
		const made = plugin({ include: '**/*.md' });
		allow.check = () => false;
		try {
			const environment = { config: { root: ROOT, command: 'build' } };
			expect(await resolveId(made, './a.md?metadata', `${ROOT}/src/i.ts`, context({ environment }))).toBe(metadataId(file));
			expect(allow.calls).toEqual([]);
		} finally {
			reset();
		}
	});

	it('skips the check before Vite resolves the config, when there is no server yet', async () => {
		const made = plugin({ include: '**/*.md' }, null);
		allow.check = () => false;
		try {
			const id = join(slash(process.cwd()), 'a.md');
			expect(await resolveId(made, './a.md?metadata', join(slash(process.cwd()), 'i.ts'))).toBe(metadataId(id));
			expect(allow.calls).toEqual([]);
		} finally {
			reset();
		}
	});

	it('never calls realpath or the fs.allow check for an id the cheaper checks refuse', async () => {
		const made = plugin({ include: 'src/**/*.md', exclude: 'src/drafts/**' });
		const seen: string[] = [];
		real.native = (path: string) => {
			seen.push(path);
			return path;
		};
		try {
			for (const id of [`${ROOT}/src/drafts/d.md`, `${ROOT}/src//a.md`, `${ROOT}/src/a.txt`, `${ROOT}/other/a.md`, 'src/a.md']) {
				expect(await rejection(() => hook(made, 'load').handler.call(context(), metadataId(id))), id).toEqual(FORGED);
			}
			expect(seen).toEqual([]);
			expect(allow.calls).toEqual([]);
			await rejection(() => hook(made, 'load').handler.call(context(), metadataId(`${ROOT}/src/gone.md`)));
			expect(seen).toEqual([`${ROOT}/src/gone.md`]);
		} finally {
			reset();
		}
	});

	it('does not call realpath when fs.allow refuses', async () => {
		const made = plugin({ include: '**/*.md' });
		const seen: string[] = [];
		real.native = (path: string) => {
			seen.push(path);
			return path;
		};
		allow.check = () => false;
		try {
			await rejection(() => hook(made, 'load').handler.call(context(), metadataId(file)));
			expect(seen).toEqual([]);
		} finally {
			reset();
		}
	});
});

