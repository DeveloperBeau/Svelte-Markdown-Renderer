/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { dirname, join } from 'node:path/posix';
import ts from 'typescript';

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

export function ringOf(path: string): Ring | undefined {
	if (COMPOSITION.includes(path)) return 'composition';
	const match = /^src\/(entities|domain|infrastructure)\//.exec(path);
	return match ? (match[1] as Ring) : undefined;
}

interface Import {
	spec: string;
	typeOnly: boolean;
}

interface Scan {
	imports: Import[];
	/** Number of `import(...)` expressions. */
	dynamicImports: number;
}

/** Reads the module syntax of one file from its TypeScript syntax tree, so strings, comments, templates and regexes cannot confuse it. */
function scan(file: string, source: string): Scan {
	const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, undefined, ts.ScriptKind.TS);
	const imports: Import[] = [];
	let dynamicImports = 0;
	const visit = (node: ts.Node): void => {
		if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
			imports.push({ spec: node.moduleSpecifier.text, typeOnly: node.importClause?.isTypeOnly ?? false });
		} else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
			imports.push({ spec: node.moduleSpecifier.text, typeOnly: node.isTypeOnly });
		} else if (
			ts.isImportEqualsDeclaration(node) &&
			ts.isExternalModuleReference(node.moduleReference) &&
			ts.isStringLiteral(node.moduleReference.expression)
		) {
			imports.push({ spec: node.moduleReference.expression.text, typeOnly: node.isTypeOnly });
		} else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
			dynamicImports++;
		}
		ts.forEachChild(node, visit);
	};
	visit(tree);
	return { imports, dynamicImports };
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
		for (const { spec, typeOnly } of scan(file, files[file] as string).imports) {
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
		const { imports, dynamicImports } = scan(file, source);
		for (let i = 0; i < dynamicImports; i++) {
			violations.push({ file, rule: 'dynamic-import', detail: 'dynamic import()' });
		}
		for (const { spec, typeOnly } of imports) {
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
