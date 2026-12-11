/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readdirSync, readFileSync } from 'node:fs';
import { join, posix, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkRings, RANKS, ringOf, type Files, type Ring } from './helpers/ringCheck.js';
import { fuzzIterations, fuzzSeeds, pick, runSeeded, type Random } from './fuzz/prng.js';

const root = join(import.meta.dirname, '..');

function realTree(): Files {
	const files: Files = {};
	for (const entry of readdirSync(join(root, 'src'), { recursive: true, withFileTypes: true })) {
		if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
		const full = join(entry.parentPath, entry.name);
		files[relative(root, full).split('\\').join('/')] = readFileSync(full, 'utf8');
	}
	return files;
}

const rules = (files: Files) => checkRings(files).map((v) => v.rule);

describe('ring check: real tree', () => {
	it('has no violations', () => {
		const files = realTree();
		expect(Object.keys(files)).toContain('src/index.ts');
		expect(checkRings(files)).toEqual([]);
	});
});

describe('ringOf', () => {
	it.each([
		['src/entities/a.ts', 'entities'],
		['src/domain/deep/a.ts', 'domain'],
		['src/infrastructure/a.ts', 'infrastructure'],
		['src/index.ts', 'composition'],
		['src/compiler.ts', 'composition'],
		['src/frontmatter.ts', 'composition']
	])('%s is %s', (path, ring) => {
		expect(ringOf(path)).toBe(ring);
	});

	it.each(['src/other/z.ts', 'src/domainx/a.ts', 'lib/src/domain/a.ts', 'src/x.ts', 'test/a.ts', 'src/entities.ts'])(
		'%s has no ring',
		(path) => {
			expect(ringOf(path)).toBeUndefined();
		}
	);
});

describe('ring check: failures', () => {
	it('reports an outward import', () => {
		const v = checkRings({ 'src/entities/x.ts': "import { y } from '../domain/y.js';" });
		expect(v).toEqual([
			{ file: 'src/entities/x.ts', rule: 'outward-import', detail: 'entities imports domain (src/domain/y.ts)' }
		]);
	});

	it('reports a file in no ring', () => {
		expect(checkRings({ 'src/other/z.ts': 'export const z = 1;' })).toEqual([
			{ file: 'src/other/z.ts', rule: 'no-ring', detail: 'file belongs to no ring' }
		]);
	});

	it('reports an import that leaves every ring', () => {
		const v = checkRings({ 'src/domain/a.ts': "import { t } from '../../test/t.js';" });
		expect(v).toEqual([
			{ file: 'src/domain/a.ts', rule: 'no-ring', detail: 'test/t.ts belongs to no ring' }
		]);
	});

	it('reports a dynamic import', () => {
		const v = checkRings({ 'src/domain/a.ts': "export const f = () => import('vite');" });
		expect(v).toEqual([{ file: 'src/domain/a.ts', rule: 'dynamic-import', detail: 'dynamic import()' }]);
	});

	it('reports each dynamic import, including spaced ones', () => {
		expect(rules({ 'src/domain/a.ts': "import('a'); import ('b');" })).toEqual(['dynamic-import', 'dynamic-import']);
	});

	it('lets vitePlugin import exactly createFilter and isFileLoadingAllowed from vite at runtime, plus any type', () => {
		const file = 'src/infrastructure/vitePlugin.ts';
		expect(rules({ [file]: "import { createFilter, isFileLoadingAllowed } from 'vite';" })).toEqual([]);
		expect(rules({ [file]: "import { createFilter } from 'vite';\nimport { isFileLoadingAllowed } from 'vite';" })).toEqual([]);
		expect(rules({ [file]: "import { createFilter, type Plugin } from 'vite';\nimport type { Rollup } from 'vite';" })).toEqual([]);
	});

	it.each([
		["import { createFilter, build } from 'vite';", 'runtime import of build from vite'],
		["import { createFilter as build, isFileLoadingAllowed } from 'vite';\nimport { loadEnv as isFileLoadingAllowed2 } from 'vite';", 'runtime import of loadEnv from vite'],
		["import vite from 'vite';", 'runtime import of default from vite'],
		["import * as vite from 'vite';", 'runtime import of * from vite'],
		["import 'vite';", 'runtime import of vite for its side effects'],
		["export { createFilter } from 'vite';", 'runtime re-export from vite'],
		["import { createFilter } from 'vite/internal';", 'runtime import of vite/internal']
	])('reports %j in vitePlugin', (source, detail) => {
		expect(checkRings({ 'src/infrastructure/vitePlugin.ts': source })).toEqual([
			{ file: 'src/infrastructure/vitePlugin.ts', rule: 'runtime-import', detail }
		]);
	});

	it('reports a runtime vite import outside vitePlugin', () => {
		const v = checkRings({ 'src/domain/parse.ts': "import { createFilter } from 'vite';" });
		expect(v).toEqual([{ file: 'src/domain/parse.ts', rule: 'runtime-import', detail: 'runtime import of vite' }]);
	});

	it('reports a runtime svelte/compiler import outside script', () => {
		const v = checkRings({ 'src/domain/render.ts': "import { parse } from 'svelte/compiler';" });
		expect(v).toEqual([
			{ file: 'src/domain/render.ts', rule: 'runtime-import', detail: 'runtime import of svelte/compiler' }
		]);
	});

	it('reports a runtime bare svelte or vite subpath import', () => {
		expect(rules({ 'src/domain/a.ts': "import { x } from 'svelte';" })).toEqual(['runtime-import']);
		expect(rules({ 'src/domain/a.ts': "import { x } from 'vite/client';" })).toEqual(['runtime-import']);
	});

	it('pins each runtime import to its one file', () => {
		expect(rules({ 'src/infrastructure/vitePlugin.ts': "import { parse } from 'svelte/compiler';" })).toEqual([
			'runtime-import'
		]);
		expect(rules({ 'src/domain/script.ts': "import { createFilter } from 'vite';" })).toEqual(['runtime-import']);
		expect(rules({ 'src/domain/script.ts': "import { compile } from 'svelte/internal';" })).toEqual(['runtime-import']);
		expect(rules({ 'src/domain/other.ts': "import { x } from 'vite';" })).toEqual(['runtime-import']);
	});

	it('treats an inline type modifier as a runtime import', () => {
		expect(rules({ 'src/domain/a.ts': "import { type Plugin } from 'vite';" })).toEqual(['runtime-import']);
	});

	it('treats export-star as a runtime import', () => {
		expect(rules({ 'src/domain/a.ts': "export * from 'vite';" })).toEqual(['runtime-import']);
	});

	it('treats a side-effect import as a runtime import', () => {
		expect(rules({ 'src/domain/a.ts': "import 'svelte';" })).toEqual(['runtime-import']);
	});

	it('treats a multi-line import as a runtime import', () => {
		const source = "import {\n\ttype A,\n\tb\n} from\n\t'vite';";
		expect(rules({ 'src/domain/a.ts': source })).toEqual(['runtime-import']);
		const typeFirst = "import {\n\ta,\n\ttype b\n} from 'vite';";
		expect(rules({ 'src/domain/a.ts': typeFirst })).toEqual(['runtime-import']);
	});

	it('treats a re-export list as a runtime import', () => {
		expect(rules({ 'src/domain/a.ts': "export { a } from 'svelte';" })).toEqual(['runtime-import']);
	});

	it('is not fooled by a comment between from and the specifier', () => {
		expect(rules({ 'src/domain/a.ts': "import { a } from /* why */ 'vite';" })).toEqual(['runtime-import']);
	});

	it('handles unusual whitespace around the statement', () => {
		expect(rules({ 'src/domain/a.ts': "import'vite';" })).toEqual(['runtime-import']);
		expect(rules({ 'src/domain/a.ts': "import  'vite';" })).toEqual(['runtime-import']);
		expect(rules({ 'src/domain/a.ts': "import {a} from'vite';" })).toEqual(['runtime-import']);
		expect(rules({ 'src/domain/a.ts': "import  type  { a } from 'vite';" })).toEqual([]);
	});

	it('does not read a quoted string after other code as an import', () => {
		const source = "export const a = 'vite';\nexport const b = ['svelte'];\nconst c = 'x'; export { c };";
		expect(rules({ 'src/domain/a.ts': source })).toEqual([]);
	});

	it('treats a default import named type or typed as a runtime import', () => {
		expect(rules({ 'src/domain/a.ts': "import type from 'vite';" })).toEqual(['runtime-import']);
		expect(rules({ 'src/domain/a.ts': "import type  from 'vite';" })).toEqual(['runtime-import']);
		expect(rules({ 'src/domain/a.ts': "import typed from 'vite';" })).toEqual(['runtime-import']);
		expect(rules({ 'src/domain/a.ts': "import type from_x from 'vite';" })).toEqual([]);
	});

	it('reports a frontmatter chain that reaches script.ts', () => {
		const v = checkRings({
			'src/frontmatter.ts': "export { f } from './domain/frontmatter.js';",
			'src/domain/frontmatter.ts': "import { s } from './script.js';",
			'src/domain/script.ts': "import { parse } from 'svelte/compiler';"
		});
		expect(v).toEqual([
			{
				file: 'src/domain/frontmatter.ts',
				rule: 'reach',
				detail: 'src/frontmatter.ts reaches src/domain/script.ts'
			}
		]);
	});

	it('reports a frontmatter chain that reaches svelte/compiler or vite', () => {
		const base = { 'src/frontmatter.ts': "export { f } from './domain/f.js';" };
		const viaCompiler = checkRings({ ...base, 'src/domain/f.ts': "import { parse } from 'svelte/compiler';" });
		expect(viaCompiler.map((v) => v.rule)).toEqual(['runtime-import', 'reach']);
		const viaVite = checkRings({ ...base, 'src/domain/f.ts': "import { createFilter } from 'vite';" });
		expect(viaVite.map((v) => v.rule)).toEqual(['runtime-import', 'reach']);
	});

	it('reports a frontmatter chain that reaches the allowed files two hops away', () => {
		const v = checkRings({
			'src/frontmatter.ts': "export { f } from './domain/a.js';",
			'src/domain/a.ts': "export { b } from './b.js';",
			'src/domain/b.ts': "export { s } from './script.js';",
			'src/domain/script.ts': ''
		});
		expect(v.map((x) => [x.file, x.rule])).toEqual([['src/domain/b.ts', 'reach']]);
	});

	it('reports a compiler chain that reaches vite', () => {
		const v = checkRings({
			'src/compiler.ts': "export { p } from './infrastructure/vitePlugin.js';",
			'src/infrastructure/vitePlugin.ts': "import { createFilter } from 'vite';"
		});
		expect(v).toEqual([
			{
				file: 'src/infrastructure/vitePlugin.ts',
				rule: 'reach',
				detail: 'src/compiler.ts reaches vite'
			}
		]);
	});

	it('lets the compiler chain reach svelte/compiler and script.ts', () => {
		const v = checkRings({
			'src/compiler.ts': "export { s } from './domain/script.js';",
			'src/domain/script.ts': "import { parse } from 'svelte/compiler';"
		});
		expect(v).toEqual([]);
	});

	it('survives import cycles while walking a chain', () => {
		const v = checkRings({
			'src/frontmatter.ts': "export { a } from './domain/a.js';",
			'src/domain/a.ts': "import { b } from './b.js'; import { a2 } from './a.js';",
			'src/domain/b.ts': "import { a } from './a.js';"
		});
		expect(v).toEqual([]);
	});

	it('skips a root that is absent', () => {
		expect(checkRings({ 'src/domain/a.ts': 'export {};' })).toEqual([]);
	});

	it('ignores a chain that stops at a missing file', () => {
		const v = checkRings({ 'src/frontmatter.ts': "export { a } from './domain/missing.js';" });
		expect(v).toEqual([]);
	});

	it('does not follow type-only imports when walking a chain', () => {
		const v = checkRings({
			'src/frontmatter.ts': "import type { S } from './domain/script.js';",
			'src/domain/script.ts': "import { parse } from 'svelte/compiler';"
		});
		expect(v).toEqual([]);
	});
});

describe('ring check: successes', () => {
	it('allows same-ring and inward imports', () => {
		const v = checkRings({
			'src/entities/a.ts': "import type { B } from './b.js';",
			'src/domain/a.ts': "import { A } from '../entities/a.js'; import { b } from './b.js';",
			'src/infrastructure/a.ts': "import { x } from '../domain/a.js';",
			'src/index.ts': "export { x } from './infrastructure/a.js';"
		});
		expect(v).toEqual([]);
	});

	it('allows type-only imports of vite and svelte anywhere', () => {
		const v = checkRings({
			'src/domain/a.ts': "import type { Plugin } from 'vite'; export type { Component } from 'svelte'; export type * from 'svelte/compiler';",
			'src/entities/a.ts': "import type Foo from 'vite';"
		});
		expect(v).toEqual([]);
	});

	it('allows the two pinned runtime imports in their files', () => {
		const v = checkRings({
			'src/infrastructure/vitePlugin.ts': "import { createFilter } from 'vite';",
			'src/domain/script.ts': "import { parse } from 'svelte/compiler';"
		});
		expect(v).toEqual([]);
	});

	it('ignores imports and dynamic imports inside comments', () => {
		const v = checkRings({
			'src/domain/a.ts': "// import('vite')\n/* import { x } from 'vite'; */\nexport const a = 1;"
		});
		expect(v).toEqual([]);
	});

	it('ignores other bare imports and plain exports', () => {
		const v = checkRings({
			'src/domain/a.ts': "import { readFileSync } from 'node:fs'; export const a = 'b'; export default 1;"
		});
		expect(v).toEqual([]);
	});

	it('only strips a trailing .js when resolving', () => {
		const v = checkRings({ 'src/entities/a.ts': "import { b } from '../domain.json/b.js';" });
		expect(v).toEqual([
			{ file: 'src/entities/a.ts', rule: 'no-ring', detail: 'src/domain.json/b.ts belongs to no ring' }
		]);
	});

	it('resolves imports without a .js ending', () => {
		const v = checkRings({ 'src/entities/a.ts': "import { b } from '../domain/b';" });
		expect(rules({ 'src/entities/a.ts': "import { b } from '../domain/b';" })).toEqual(['outward-import']);
		expect(v[0]?.detail).toContain('src/domain/b.ts');
	});
});

describe('ring check: strings and comments', () => {
	it('sees a runtime import after a glob string whose /* is closed by a later doc comment', () => {
		const source = "const inc = '**/*.md';\nimport { createFilter } from 'vite';\n/** doc */";
		expect(rules({ 'src/domain/a.ts': source })).toEqual(['runtime-import']);
	});

	it('sees a dynamic import after a glob array and before a doc comment', () => {
		const source = "export const inc = ['**/*.md'];\nexport const f = () => import('vite');\n/** doc */";
		expect(rules({ 'src/domain/a.ts': source })).toEqual(['dynamic-import']);
	});

	it('sees an import after a URL string on the same line', () => {
		const source = "const u = 'https://x.dev'; import { a } from 'vite';";
		expect(rules({ 'src/domain/a.ts': source })).toEqual(['runtime-import']);
	});

	it('reads specifiers from double-quoted strings and template-free code', () => {
		expect(rules({ 'src/domain/a.ts': 'const u = "http://x"; import { a } from "vite";' })).toEqual(['runtime-import']);
	});

	it('handles escaped quotes inside strings', () => {
		const source = "const a = 'it\\'s // not a comment'; const b = \"say \\\"hi\\\" /*\"; import { c } from 'vite'; /* end */";
		expect(rules({ 'src/domain/a.ts': source })).toEqual(['runtime-import']);
	});

	it('keeps an escape sequence inside the string, so a comment marker before it stays in the string', () => {
		const source = "const a = '/* a\\nb'; import { c } from 'vite'; /* end */";
		expect(rules({ 'src/domain/a.ts': source })).toEqual(['runtime-import']);
	});

	it('keeps a line continuation inside the string', () => {
		const source = "const a = '/* a\\\nb'; import { c } from 'vite'; /* end */";
		expect(rules({ 'src/domain/a.ts': source })).toEqual(['runtime-import']);
	});

	it('removes a line comment between from and the specifier', () => {
		expect(rules({ 'src/domain/a.ts': "import { a } from // why\n 'vite';" })).toEqual(['runtime-import']);
	});

	it('handles template literals, including quotes and comment markers inside', () => {
		const source = "const t = `it's \"x\" // /* ${1}\n`;\nimport { a } from 'vite';\n/* end */";
		expect(rules({ 'src/domain/a.ts': source })).toEqual(['runtime-import']);
	});

	it('does not read an import written inside a string', () => {
		const source = "const a = \"import x from 'vite'\";\nconst b = 'export * from \"svelte\"';\nconst c = `import('vite')`;";
		expect(rules({ 'src/domain/a.ts': source })).toEqual([]);
	});

	it('does not read an import written inside a string as an outward edge', () => {
		const source = "const a = \"import { b } from '../domain/b.js'\";";
		expect(rules({ 'src/entities/a.ts': source })).toEqual([]);
	});

	it('does not read a comment marker inside a string as a comment', () => {
		const source = "const a = '/*'; import { b } from 'vite'; const c = '*/';";
		expect(rules({ 'src/domain/a.ts': source })).toEqual(['runtime-import']);
	});

	it('lets a multi-line string hold a statement-like line without effect', () => {
		const source = "const a = `\nimport x from 'vite';\n`;";
		expect(rules({ 'src/domain/a.ts': source })).toEqual([]);
	});

	it('reads the specifier text from the right string when several precede it', () => {
		const source = "const a = 'x'; const b = 'y'; import { c } from '../domain/c.js';";
		expect(checkRings({ 'src/entities/a.ts': source })[0]?.detail).toBe('entities imports domain (src/domain/c.ts)');
	});

	it('scans the code inside a template substitution', () => {
		expect(rules({ 'src/domain/a.ts': 'const t = `${ import(\'vite\') }`;' })).toEqual(['dynamic-import']);
	});

	it('scans nested templates inside a substitution', () => {
		const source = 'const t = `a${ `b${ import(\'vite\') }c` }d`;';
		expect(rules({ 'src/domain/a.ts': source })).toEqual(['dynamic-import']);
	});

	it('does not scan template text, or an escaped substitution', () => {
		expect(rules({ 'src/domain/a.ts': 'const t = `import(\'vite\') \\${ import(\'vite\') }`;' })).toEqual([]);
		expect(rules({ 'src/domain/a.ts': 'const t = `a\\`${ 1 } import(\'vite\')`;' })).toEqual([]);
	});

	it('keeps scanning after a template whose substitution holds braces and template text holds quotes', () => {
		const source = "const t = `// ' \" } ${ ({ a: 1 }).a } /*`;\nimport { c } from 'vite';\n/* end */";
		expect(rules({ 'src/domain/a.ts': source })).toEqual(['runtime-import']);
	});

	it('keeps scanning after a template with no substitution and after an unterminated one', () => {
		expect(rules({ 'src/domain/a.ts': "const t = `x`; import { c } from 'vite';" })).toEqual(['runtime-import']);
		expect(rules({ 'src/domain/a.ts': 'const t = `x${ 1 ' })).toEqual([]);
	});

	it('does not hide a following import behind a regex literal', () => {
		const imp = "\nimport { c } from 'vite';\n/* end */";
		for (const lead of [
			'const r = /[\'"]/;',
			'const r = /\\/\\*/;',
			'const r = /[/\'"]/;',
			'const r = /[\\]/\'"]/;',
			"const r = /\\/'/gi;",
			"f(/'/);",
			"f(a, /'/);",
			"const o = { a: /'/ };",
			"const l = [/'/];",
			"const n = !/'/.test(x);",
			"const m = a && /'/.test(x);",
			"const m = a || /'/.test(x);",
			"const m = a ? /'/ : b;",
			"if (a) { /'/.test(x); }",
			"x = 1;\n/'/.test(x);",
			"function f() { return /'/; }",
			"const k = typeof /'/;",
			"/'/.test(x);",
			"return /'/;",
			"if (x) /a'/.test(y);",
			"while (x) /'/.test(y);",
			"const r =  \t/'/;",
			"const returned = 1;\nconst r = /'/;"
		]) {
			expect(rules({ 'src/domain/a.ts': lead + imp }), lead).toEqual(['runtime-import']);
		}
	});

	it('reads a regex literal after a closing parenthesis as a regex', () => {
		const source = "if (x) /a'/.test(y); import { a } from 'vite';";
		expect(rules({ 'src/domain/a.ts': source })).toEqual(['runtime-import']);
	});

	it('reads import-equals require declarations', () => {
		expect(rules({ 'src/domain/a.ts': "import v = require('vite');" })).toEqual(['runtime-import']);
		expect(rules({ 'src/domain/a.ts': "import type V = require('vite');" })).toEqual([]);
		expect(rules({ 'src/domain/a.ts': 'import v = ns.v;' })).toEqual([]);
		const outward = checkRings({ 'src/entities/a.ts': "import d = require('../domain/d.js');" });
		expect(outward.map((v) => v.rule)).toEqual(['outward-import']);
	});

	it('counts a dynamic import with a non-literal argument, and not import.meta', () => {
		expect(rules({ 'src/domain/a.ts': 'const m = await import(name);' })).toEqual(['dynamic-import']);
		expect(rules({ 'src/domain/a.ts': 'const u = import.meta.url; const r = require(x);' })).toEqual([]);
	});

	it('ignores exports that have no module specifier', () => {
		expect(rules({ 'src/domain/a.ts': 'const a = 1; export { a }; export type { T }; export default a;' })).toEqual([]);
	});

	it('treats an import with only inline type specifiers as a runtime import', () => {
		expect(rules({ 'src/domain/a.ts': "import { type A, type B } from 'vite';" })).toEqual(['runtime-import']);
	});

	it('does not read a division as a regex literal', () => {
		const imp = "import { c } from 'vite';";
		for (const lead of [
			'const x = a / b; ',
			'const x = (a) / b; ',
			'const x = a[0] / b; ',
			'const x = 4 / b; ',
			'const x = obj.return / b; ',
			'const x = xreturn / b; ',
			'const x = mytypeof / b; ',
			'const x = $return / b; ',
			"const x = 'a' / b; ",
			'const x = a /* c */ / b; ',
			'const returned = 1; const x = a / b; ',
			'const typeofs = 1; const x = a / b; '
		]) {
			expect(rules({ 'src/domain/a.ts': `${lead}${imp} const y = d / e;` }), lead).toEqual(['runtime-import']);
		}
	});

	it('treats a slash with no closing slash on its line as not a regex', () => {
		const source = "const r = /oops\nimport { c } from 'vite'; const d = 2 / 3;";
		expect(rules({ 'src/domain/a.ts': source })).toEqual(['runtime-import']);
	});

	it('skips regex flags and stops at the first slash outside a class', () => {
		const source = "const r = /a/gimsuy; import { c } from 'vite'; const d = e / f;";
		expect(rules({ 'src/domain/a.ts': source })).toEqual(['runtime-import']);
	});

	it('does not let a regex literal end an expression early', () => {
		const source = "const r = /x/ / 2; import { c } from 'vite'; const d = e / f;";
		expect(rules({ 'src/domain/a.ts': source })).toEqual(['runtime-import']);
	});

	it('tracks braces inside a template substitution', () => {
		expect(rules({ 'src/domain/a.ts': 'const t = `${ ({ a: 1 }) && import(\'vite\') }`;' })).toEqual(['dynamic-import']);
	});

	it('does not end the scan at a stray closing brace', () => {
		expect(rules({ 'src/domain/a.ts': "}\nimport { c } from 'vite';" })).toEqual(['runtime-import']);
	});

	it('treats an unclosed block comment as running to the end', () => {
		expect(rules({ 'src/domain/a.ts': "export const a = 1; /* import { c } from 'vite';" })).toEqual([]);
	});

	it('keeps escapes inside double-quoted strings', () => {
		const sequence = 'const a = "/* a\\nb"; import { c } from \'vite\'; /* end */';
		const continuation = 'const a = "/* a\\\nb"; import { c } from \'vite\'; /* end */';
		expect(rules({ 'src/domain/a.ts': sequence })).toEqual(['runtime-import']);
		expect(rules({ 'src/domain/a.ts': continuation })).toEqual(['runtime-import']);
	});

	it('keeps an escaped newline inside template text', () => {
		const source = "const t = `a\\\n' `;\nimport { c } from 'vite';";
		expect(rules({ 'src/domain/a.ts': source })).toEqual(['runtime-import']);
	});

	it('finds the specifier when ten or more strings come before it', () => {
		const source = "const a = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10'];\nimport { c } from '../domain/c.js';";
		expect(checkRings({ 'src/entities/a.ts': source })[0]?.detail).toBe('entities imports domain (src/domain/c.ts)');
	});

	it('allows a type-only vite import inside the compiler and frontmatter chains', () => {
		const v = checkRings({
			'src/compiler.ts': "import type { Plugin } from 'vite';\nexport { a } from './domain/a.js';",
			'src/frontmatter.ts': "import type { Plugin } from 'vite';\nexport type { S } from 'svelte/compiler';\nexport { a } from './domain/a.js';",
			'src/domain/a.ts': "import type { Plugin } from 'vite';"
		});
		expect(v).toEqual([]);
	});
});

/* Fuzz: random file and import graphs drawn from the rank table. */

const RING_DIRS: Exclude<Ring, 'composition'>[] = ['entities', 'domain', 'infrastructure'];

const SYNTAX: ((spec: string) => string)[] = [
	(s) => `import { a } from '${s}';`,
	(s) => `import type { a } from '${s}';`,
	(s) => `import * as ns from '${s}';`,
	(s) => `import d from "${s}";`,
	(s) => `import '${s}';`,
	(s) => `export * from '${s}';`,
	(s) => `export { a } from '${s}';`,
	(s) => `export type { a } from '${s}';`,
	(s) => `import {\n\ta,\n\ttype b\n} from\n\t'${s}';`
];

/** Lines that must never change what the checker reports: strings that look like comment or import syntax, and comments. */
const NOISE = [
	"const g = '**/*.md';",
	"const u = 'https://example.dev/x';",
	'const q = "it\'s /* here";',
	"const h = [`/*`, '//'];",
	'/** doc */',
	'// import { a } from "../infrastructure/zzz.js";',
	'/* import("vite"); */',
	"const s = \"import { a } from '../infrastructure/zzz.js'\";",
	"const d = 'import(\"vite\")';",
	"const t = `export * from 'vite'`;",
	'const t2 = `a ${ `b ${ 1 }` } \'c\'`;',
	"const r1 = /['\"]/;",
	'const r2 = /\\/\\*/;',
	"const r3 = [/'/g, /[/]/];",
	'const dv = a / b / c;'
];

function makeGraph(next: Random) {
	const paths = ['src/index.ts'];
	const count = 2 + Math.floor(next() * 10);
	for (let i = 0; i < count; i++) paths.push(`src/${pick(next, RING_DIRS)}/f${i}.ts`);
	const files: Files = {};
	const outward: string[] = [];
	for (const path of paths) {
		const lines: string[] = [];
		const edges = Math.floor(next() * 6);
		for (let e = 0; e < edges; e++) {
			if (next() < 0.5) lines.push(pick(next, NOISE));
			const target = pick(next, paths);
			const rel = posix.relative(posix.join('/', path, '..'), posix.join('/', target)).replace(/\.ts$/, '.js');
			lines.push(pick(next, SYNTAX)(rel.startsWith('.') ? rel : `./${rel}`));
			if (next() < 0.5) lines.push(pick(next, NOISE));
			if (RANKS[ringOf(target) as Ring] > RANKS[ringOf(path) as Ring]) outward.push(`${path} -> ${target}`);
		}
		files[path] = lines.join('\n');
	}
	return { files, outward };
}

describe('ring check: fuzz', () => {
	for (const seed of fuzzSeeds()) {
		it(`reports every outward edge and no inward edge (seed ${seed})`, () => {
			runSeeded(seed, fuzzIterations(), (next) => {
				const { files, outward } = makeGraph(next);
				const violations = checkRings(files);
				const reported = violations.map((v) => `${v.file} -> ${/\((.*)\)/.exec(v.detail)?.[1]}`);
				expect(violations.every((v) => v.rule === 'outward-import')).toBe(true);
				expect(reported.sort()).toEqual(outward.sort());
			});
		});
	}
});
