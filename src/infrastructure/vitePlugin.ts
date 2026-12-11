/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFile } from 'node:fs/promises';
import type { Plugin, Rollup } from 'vite';
import { createFilter } from 'vite';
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

/** The one error for a metadata id that is not an included `.md` file, so it reveals nothing about the path. */
const FORGED = 'Expected the metadata id of a file matched by include: ?metadata is only for included files.';

type Matcher = (id: string) => boolean;
type ErrorContext = { error(error: Rollup.RollupError): never };

/** The virtual module id holding the metadata of the `.md` file at the absolute path `file`. */
export function metadataId(file: string): string {
	return METADATA_PREFIX + file + METADATA_SUFFIX;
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
 * predicate (only `true` counts) on ids that `exclude` keeps. A predicate that throws gives a `MarkdownError`
 * naming the id.
 */
function matcher<T>({ include, exclude }: MarkdownOptions<T>, root: string): Matcher {
	if (typeof include !== 'function') return createFilter(include, exclude, { resolve: root });
	const kept = createFilter(null, exclude, { resolve: root });
	return (id) => {
		if (!kept(id)) return false;
		try {
			return include(id) === true;
		} catch (error) {
			throw new MarkdownError(id, 1, 1, `Expected the include predicate to decide on this file, but it threw: ${shown(error)}`);
		}
	};
}

/**
 * The Vite plugin. It compiles each query-less `.md` id matched by `include` to Svelte source for
 * vite-plugin-svelte (configured with the `.md` extension) to compile, and serves `<file>.md?metadata` as a
 * module exporting only `metadata`. Options are validated when the plugin is made. Errors are reported with
 * their position and a code frame.
 */
export function svelteMarkdown<T>(options: MarkdownOptions<T>): Plugin {
	validateOptions(options);
	let matches = matcher(options, process.cwd());
	/** A plain `.md` path that include matches; false, never a throw, when the include predicate throws. */
	const included = (file: string): boolean => {
		if (!isMarkdownFile(file) || file.includes('#') || file.includes('\0')) return false;
		try {
			return matches(file);
		} catch {
			// A throwing predicate counts as not included.
		}
		return false;
	};
	return {
		name: NAME,
		enforce: 'pre',
		configResolved(config) {
			matches = matcher(options, config.root);
		},
		resolveId: {
			filter: { id: /\.md\?metadata$/ },
			async handler(source, importer) {
				if (!METADATA_REQUEST.test(source)) return null;
				const resolved = await this.resolve(source.slice(0, -METADATA_QUERY.length), importer, { skipSelf: true });
				if (resolved === null) return null;
				const file = resolved.id;
				try {
					if (!matches(file)) throw new MarkdownError(file, 1, 1, 'Expected a file matched by include: ?metadata is only for included files.');
				} catch (error) {
					rethrow(this, error, file, null);
				}
				return metadataId(file);
			}
		},
		load: {
			filter: { id: /^\0svelte-markdown-renderer:metadata:/ },
			async handler(id) {
				if (!id.startsWith(METADATA_PREFIX) || !id.endsWith(METADATA_SUFFIX)) return null;
				const file = id.slice(METADATA_PREFIX.length, -METADATA_SUFFIX.length);
				// Vite serves \0 ids over HTTP at /@id/__x00__..., so this id may be forged: the file is read only when it
				// is an included .md file, and every other id gets one fixed error that says nothing about the path.
				if (!included(file)) rethrow(this, new MarkdownError('<metadata>', 1, 1, FORGED), '<metadata>', null);
				const source = await readFile(file, 'utf8');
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
				try {
					if (!matches(id)) throw new MarkdownError(id, 1, 1, NOT_INCLUDED);
					return { code: compileMarkdown(code, id, options), map: { mappings: '' } };
				} catch (error) {
					return rethrow(this, error, id, code);
				}
			}
		},
		hotUpdate({ file, modules, timestamp }) {
			// A predicate that throws is reported when the page is next compiled; the update is left alone here.
			if (!included(file)) return;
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
