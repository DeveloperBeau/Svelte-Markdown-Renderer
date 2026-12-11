/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { dirname, join } from 'node:path/posix';

/** Ring ranks: a file may import its own ring or a lower one, never a higher one. */
export const RANKS = { entities: 0, domain: 1, infrastructure: 2, composition: 3 } as const;
export type Ring = keyof typeof RANKS;

export type Rule = 'outward-import' | 'no-ring' | 'dynamic-import' | 'runtime-import' | 'reach';
export interface Violation {
	file: string;
	rule: Rule;
	detail: string;
}

/** Source text by repo-relative posix path. */
export type Files = Record<string, string>;

const COMPOSITION = ['src/index.ts', 'src/compiler.ts', 'src/frontmatter.ts'];
const VITE_FILE = 'src/infrastructure/vitePlugin.ts';
const SCRIPT_FILE = 'src/domain/script.ts';
// One pass over the source: a comment, or a quoted string or template literal (with escapes).
// Strings are matched in the same pass so a comment marker inside a string is not a comment.
const TOKEN = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|(['"`])(?:\\[\s\S]|(?!\1)[^\\])*\1/g;
// A statement is a keyword, a head up to the first masked specifier, and the specifier's index.
const STATEMENT = /\b(?:import|export)\b([^'";]*?)'(\d+)'/g;
// The head of a side-effect import is blank.
const BARE_HEAD = /^\s*$/;
// Stryker disable next-line Regex: the \b only guards an identifier ending in "from" right before the quote, which is not valid syntax.
const FROM_HEAD = /\bfrom\s*$/;
// A leading `type` makes the whole statement type-only, unless `type` is a default import name.
const TYPE_HEAD = /^\s+type\b(?!\s+from\b)/;
const DYNAMIC = /\bimport\s*\(/g;

export function ringOf(path: string): Ring | undefined {
	if (COMPOSITION.includes(path)) return 'composition';
	const match = /^src\/(entities|domain|infrastructure)\//.exec(path);
	return match ? (match[1] as Ring) : undefined;
}

interface Import {
	spec: string;
	typeOnly: boolean;
}

interface Masked {
	/** Source with comments removed and every string replaced by `'<index>'`. */
	code: string;
	strings: string[];
}

function mask(source: string): Masked {
	// Stryker disable next-line ArrayDeclaration: indices are relative to this array, so a seeded entry only shifts them.
	const strings: string[] = [];
	const code = source.replace(TOKEN, (token) =>
		token.startsWith('/') ? '' : `'${strings.push(token.slice(1, -1)) - 1}'`
	);
	return { code, strings };
}

function importsOf(source: string): Import[] {
	const found: Import[] = [];
	const { code, strings } = mask(source);
	for (const match of code.matchAll(STATEMENT)) {
		const head = match[1] as string;
		if (!BARE_HEAD.test(head) && !FROM_HEAD.test(head)) continue;
		found.push({ spec: strings[Number(match[2])] as string, typeOnly: TYPE_HEAD.test(head) });
	}
	return found;
}

function resolve(from: string, spec: string): string {
	return join(dirname(from), spec).replace(/\.js$/, '') + '.ts';
}

function isRelative(spec: string): boolean {
	return spec.startsWith('.');
}

function isPackage(spec: string, name: string): boolean {
	return spec === name || spec.startsWith(`${name}/`);
}

/** Files that may import `spec` at runtime. */
function runtimeAllowed(file: string, spec: string): boolean {
	return (file === VITE_FILE && spec === 'vite') || (file === SCRIPT_FILE && spec === 'svelte/compiler');
}

// Reach rules follow runtime imports only. A type-only import is erased at build time, so
// `import type { Plugin } from 'vite'` in a chain from compiler or frontmatter is allowed.
function reachRule(root: string, files: Files, forbidden: (spec: string, target: string) => boolean): Violation[] {
	const found: Violation[] = [];
	const seen = new Set<string>();
	const queue = root in files ? [root] : [];
	for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
		if (seen.has(file)) continue;
		seen.add(file);
		for (const { spec, typeOnly } of importsOf(files[file] as string)) {
			if (typeOnly) continue;
			const target = isRelative(spec) ? resolve(file, spec) : spec;
			if (forbidden(spec, target)) found.push({ file, rule: 'reach', detail: `${root} reaches ${target}` });
			else if (target in files) queue.push(target);
		}
	}
	return found;
}

export function checkRings(files: Files): Violation[] {
	const violations: Violation[] = [];
	for (const [file, source] of Object.entries(files)) {
		const ring = ringOf(file);
		if (ring === undefined) {
			violations.push({ file, rule: 'no-ring', detail: 'file belongs to no ring' });
			continue;
		}
		for (const _dynamic of mask(source).code.matchAll(DYNAMIC)) {
			violations.push({ file, rule: 'dynamic-import', detail: 'dynamic import()' });
		}
		for (const { spec, typeOnly } of importsOf(source)) {
			if (isRelative(spec)) {
				const target = resolve(file, spec);
				const targetRing = ringOf(target);
				if (targetRing === undefined) {
					violations.push({ file, rule: 'no-ring', detail: `${target} belongs to no ring` });
				} else if (RANKS[targetRing] > RANKS[ring]) {
					violations.push({ file, rule: 'outward-import', detail: `${ring} imports ${targetRing} (${target})` });
				}
			} else if (!typeOnly && (isPackage(spec, 'vite') || isPackage(spec, 'svelte')) && !runtimeAllowed(file, spec)) {
				violations.push({ file, rule: 'runtime-import', detail: `runtime import of ${spec}` });
			}
		}
	}
	const compilerForbidden = (spec: string) => isPackage(spec, 'vite');
	const frontmatterForbidden = (spec: string, target: string) =>
		compilerForbidden(spec) || spec === 'svelte/compiler' || target === SCRIPT_FILE;
	return [
		...violations,
		...reachRule('src/frontmatter.ts', files, frontmatterForbidden),
		...reachRule('src/compiler.ts', files, compilerForbidden)
	];
}
