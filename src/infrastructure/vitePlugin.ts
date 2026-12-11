/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isAbsolute, posix, sep } from 'node:path';
import type { Plugin, ResolvedConfig, Rollup } from 'vite';
import { createFilter, isFileLoadingAllowed } from 'vite';
import { MarkdownError } from '../entities/MarkdownError.js';
import type { MarkdownOptions } from '../entities/options.js';
import { codeFrame } from '../domain/codeFrame.js';
import { compileMarkdown } from '../domain/compile.js';
import { isMarkdownError, shown } from '../domain/errors.js';
import { metadataModule } from '../domain/metadataModule.js';
import { validateOptions } from '../domain/options.js';

const NAME = 'svelte-markdown-renderer';
/**
 * The metadata module id is `<prefix><absolute path><suffix>`. The suffix keeps ".md" from ending the id or
 * coming before "?" or "#", so neither this plugin's transform nor vite-plugin-svelte's id filter ever matches it.
 */
const METADATA_PREFIX = `\0${NAME}:metadata:`;
const METADATA_SUFFIX = '.smr-metadata.js';
const METADATA_QUERY = '?metadata';
/** A request for a metadata module: a `.md` path followed by exactly `?metadata`. */
const METADATA_REQUEST = /^[^?#]+\.md\?metadata$/;
const MD = /\.md$/;

const NOT_INCLUDED =
	'Expected a .md file matched by include, but this one is not in include; add it to include, or import it with a query such as ?raw.';

/** The one error for a metadata request or id that is not an included `.md` file, so it reveals nothing about the path. */
const FORGED = 'Expected the metadata id of a file matched by include: ?metadata is only for included files.';
/** The file named in errors about a refused metadata path, in place of the path itself. */
const METADATA_FILE = '<metadata>';

type Matcher = (id: string) => boolean;
type ErrorContext = { error(error: Rollup.RollupError): never };

/** The virtual module id holding the metadata of the `.md` file at the absolute path `file`. */
export function metadataId(file: string): string {
	return METADATA_PREFIX + file + METADATA_SUFFIX;
}

/** The path with a leading Windows drive letter in upper case, which Windows APIs may report in either case. */
function driveUpper(path: string): string {
	return path.replace(/^[a-z]:/, (drive) => drive.toUpperCase());
}

/**
 * Whether `real` (from `realpathSync.native`, with the platform separator) is the path `file` (a Vite id, with
 * "/"): equal once separators are "/" and a leading drive letter is upper case. Any other difference, in letter
 * case or through a symlink, means `file` is not the file's own real path.
 */
export function sameFile(real: string, file: string): boolean {
	return driveUpper(real.split(sep).join('/')) === driveUpper(file);
}

/** A query-less `.md` file id, which is not a virtual module. */
function isMarkdownFile(id: string): boolean {
	return MD.test(id) && !id.includes('?') && !id.startsWith('\0');
}

/**
 * A `MarkdownError` as a Rollup error: the message starts with the 1-based `file:line:column`, `loc.column` is
 * 0-based as Vite expects, and `frame` shows `source` when the error is in that file (`id`).
 */
export function toRollupError(error: MarkdownError, id: string, source: string | null): Rollup.RollupError {
	const { file, line, column } = error;
	const mapped: Rollup.RollupError = {
		message: `${file}:${line}:${column}: ${error.message}`,
		id,
		loc: { file, line, column: column - 1 }
	};
	if (source !== null && file === id) mapped.frame = codeFrame(source, line, column);
	return mapped;
}

/** Reports a `MarkdownError` (from any copy of the class) through `ctx.error`; rethrows anything else unchanged. */
export function rethrow(ctx: ErrorContext, error: unknown, id: string, source: string | null): never {
	if (!isMarkdownError(error)) throw error;
	return ctx.error(toRollupError(error, id, source));
}

/**
 * Whether an absolute id is included: Vite's `createFilter` over the patterns, resolved against `root`, or the
 * predicate (only `true` counts) on ids that `exclude` keeps. A predicate that throws throws through.
 */
function matcher<T>({ include, exclude }: MarkdownOptions<T>, root: string): Matcher {
	if (typeof include !== 'function') return createFilter(include, exclude, { resolve: root });
	const kept = createFilter(null, exclude, { resolve: root });
	return (id) => kept(id) && include(id) === true;
}

/** What the gate decides for a path: included, refused, or refused because the include predicate threw. */
type Verdict = { included: boolean; threw: string | null };

/**
 * The Vite plugin. It compiles each query-less `.md` id matched by `include` to Svelte source for
 * vite-plugin-svelte (configured with the `.md` extension) to compile, and serves `<file>.md?metadata` as a
 * module exporting only `metadata`. Options are validated when the plugin is made. Errors are reported with
 * their position and a code frame.
 */
export function svelteMarkdown<T>(options: MarkdownOptions<T>): Plugin {
	validateOptions(options);
	let matches = matcher(options, process.cwd());
	/** The resolved config, for a hook context that carries no environment of its own. */
	let resolvedConfig: ResolvedConfig | null = null;
	/**
	 * Whether the dev server may serve `file` at all: Vite's own `server.fs.allow` and `server.fs.deny` check, which
	 * the metadata route would otherwise skip, leaving include as the only boundary. In a build there is no server
	 * and Vite applies no such check (a build reads whatever the project imports), so neither does this.
	 */
	const servable = (config: ResolvedConfig | undefined, file: string): boolean => {
		const used = config ?? resolvedConfig;
		if (used === null || used.command === 'build') return true;
		return isFileLoadingAllowed(used as Parameters<typeof isFileLoadingAllowed>[0], file);
	};
	/**
	 * The gate every hook that touches a path goes through. A path passes only when it is absolute, already
	 * normalised (no "//", "." or ".." segments, which glob matching reads differently for include and exclude),
	 * ends in ".md", holds no "?", "#" or "\0", and include and exclude match it. Nothing here touches the file.
	 */
	const gate = (file: string): Verdict => {
		const plain = isAbsolute(file) && posix.normalize(file) === file && isMarkdownFile(file);
		if (!plain || file.includes('#') || file.includes('\0')) return { included: false, threw: null };
		try {
			return { included: matches(file), threw: null };
		} catch (error) {
			return { included: false, threw: shown(error) };
		}
	};
	/**
	 * The gate for a path about to be read: it must also be the file's own real path (a Windows drive letter may
	 * differ in case, nothing else may). On a case-insensitive
	 * filesystem `src/Drafts/x.md` reads `src/drafts/x.md` while exclude (case-sensitive) misses it, and a symlink
	 * reads a file by another path, so any difference refuses: with Vite's `resolve.preserveSymlinks` on, posts
	 * reached through a symlink are refused on purpose. A missing file is refused the same way, and so is a file
	 * the dev server's fs.allow keeps out.
	 */
	const readable = (file: string, config: ResolvedConfig | undefined): boolean => {
		if (!gate(file).included || !servable(config, file)) return false;
		try {
			return sameFile(realpathSync.native(file), file);
		} catch {
			// A file that does not exist has no real path.
		}
		return false;
	};
	/** Reports the one fixed error for a refused metadata request or id, naming no path and showing no frame. */
	const refuse = (ctx: ErrorContext): never => rethrow(ctx, new MarkdownError(METADATA_FILE, 1, 1, FORGED), METADATA_FILE, null);
	return {
		name: NAME,
		enforce: 'pre',
		configResolved(config) {
			resolvedConfig = config;
			matches = matcher(options, config.root);
		},
		resolveId: {
			filter: { id: /\.md\?metadata$/ },
			async handler(source, importer) {
				if (!METADATA_REQUEST.test(source)) return null;
				const resolved = await this.resolve(source.slice(0, -METADATA_QUERY.length), importer, { skipSelf: true });
				// Requests reach here over HTTP too (/@fs/<path>.md?metadata), so an unresolved or refused path gets the
				// same fixed error, which says nothing about whether the file exists or what it holds.
				if (resolved === null || !readable(resolved.id, this.environment?.config)) return refuse(this);
				return metadataId(resolved.id);
			}
		},
		load: {
			filter: { id: /^\0svelte-markdown-renderer:metadata:/ },
			async handler(id) {
				if (!id.startsWith(METADATA_PREFIX) || !id.endsWith(METADATA_SUFFIX)) return null;
				const file = id.slice(METADATA_PREFIX.length, -METADATA_SUFFIX.length);
				// Vite serves \0 ids over HTTP at /@id/__x00__..., so this id may be forged: the file is read only when it
				// passes the gate as its own real path, and every other id, or a read that fails, gets the one fixed error.
				if (!readable(file, this.environment?.config)) return refuse(this);
				let source: string;
				try {
					source = await readFile(file, 'utf8');
				} catch {
					return refuse(this);
				}
				this.addWatchFile(file);
				try {
					return metadataModule(source, file, options);
				} catch (error) {
					return rethrow(this, error, file, source);
				}
			}
		},
		transform: {
			filter: { id: { include: /\.md$/, exclude: [/\?/, /^\0/] } },
			handler(code, id) {
				if (!isMarkdownFile(id)) return null;
				const { included, threw } = gate(id);
				// Transform runs only on ids Vite already chose to serve, with their content in hand, so its errors name
				// the file and show a frame for debugging.
				if (threw !== null) {
					const message = `Expected the include predicate to decide on this file, but it threw: ${threw}`;
					return rethrow(this, new MarkdownError(id, 1, 1, message), id, code);
				}
				if (!included) return rethrow(this, new MarkdownError(id, 1, 1, NOT_INCLUDED), id, code);
				try {
					return { code: compileMarkdown(code, id, options), map: { mappings: '' } };
				} catch (error) {
					return rethrow(this, error, id, code);
				}
			}
		},
		hotUpdate({ file, modules, timestamp }) {
			// A predicate that throws is reported when the page is next compiled; the update is left alone here.
			if (!gate(file).included) return;
			const graph = this.environment.moduleGraph;
			const metadata = graph.getModuleById(metadataId(file));
			if (metadata === undefined) return;
			// The compiled page accepts its own updates, which would stop the update before it reaches the importers
			// of the metadata (list pages), so the metadata module joins the update and goes on to its importers.
			graph.invalidateModule(metadata, new Set(), timestamp, true);
			return [...modules, metadata];
		}
	};
}
