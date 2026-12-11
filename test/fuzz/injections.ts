/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { pick, type Random } from './prng.js';
import { oneIn } from './rng.js';

/**
 * One unsupported construct. Entries that hold a list start with a paragraph line, so a list just before the
 * injection can never run into them. `source` is inserted as its own block, `line` (0-based, within `source`) and
 * `column` (1-based) are where parsing must fail, and `at` is the text that starts there. `atEnd` entries go
 * after every other block, so nothing later can close them.
 */
export type Injection = { name: string; source: string; line: number; column: number; at: string; atEnd?: true };

const nest = (depth: number) =>
	Array.from({ length: depth }, (_, k) => (k % 2 === 0 ? '*' : '**') + 'a ').join('') + 'b';

const script = (body: string) => `<script>\n${body}\n</script>`;

/** Every construct the parser must reject, with the position it must report. */
export const INJECTIONS: readonly Injection[] = [
	{ name: 'table row', source: '| a | b |', line: 0, column: 1, at: '|' },
	{ name: 'setext heading (=)', source: 'Title\n===', line: 1, column: 1, at: '===' },
	{ name: 'setext heading (-)', source: 'Title\n---', line: 1, column: 1, at: '---' },
	{ name: 'heading level 1', source: '# Title', line: 0, column: 1, at: '# ' },
	{ name: 'heading level 4', source: '#### Deep', line: 0, column: 1, at: '####' },
	{ name: 'quote holding a heading', source: '> ## h', line: 0, column: 3, at: '##' },
	{ name: 'lowercase HTML tag', source: '<div>x</div>', line: 0, column: 1, at: '<div' },
	{ name: 'inline HTML tag', source: 'text <span>x</span>', line: 0, column: 6, at: '<span' },
	{ name: 'HTML comment', source: '<!-- c -->', line: 0, column: 1, at: '<!--' },
	{ name: 'svelte tag', source: '<svelte:head />', line: 0, column: 1, at: '<svelte:' },
	{ name: 'reference link', source: 'see [a][b]', line: 0, column: 5, at: '[a]' },
	{ name: 'link definition', source: '[a]: https://x.dev', line: 0, column: 1, at: '[a]:' },
	{ name: 'autolink', source: 'go <https://x.dev>', line: 0, column: 4, at: '<https:' },
	{ name: 'hard break (spaces)', source: 'line  \nnext', line: 0, column: 5, at: '  ' },
	{ name: 'hard break (backslash)', source: 'line\\\nnext', line: 0, column: 5, at: '\\' },
	{ name: 'nested list', source: 'intro\n- a\n  - b', line: 2, column: 3, at: '- b' },
	{ name: 'empty list item', source: 'intro\n- a\n- ', line: 2, column: 1, at: '- ' },
	{ name: 'component mid-paragraph', source: 'text <Note />', line: 0, column: 6, at: '<Note' },
	{ name: 'text after a component', source: '<Note /> x', line: 0, column: 10, at: 'x' },
	{ name: 'unclosed fence', source: '```ts\ncode', line: 0, column: 1, at: '```', atEnd: true },
	{ name: 'fence info with two words', source: '```js title\nx\n```', line: 0, column: 4, at: 'js title' },
	{ name: 'unclosed **', source: 'a **b', line: 0, column: 3, at: '**' },
	{ name: 'unclosed *', source: 'a *b', line: 0, column: 3, at: '*b' },
	{ name: 'delimiter touching no text', source: 'a * b', line: 0, column: 3, at: '* ' },
	{ name: 'unclosed [', source: 'a [b', line: 0, column: 3, at: '[' },
	{ name: 'unclosed code span', source: 'a `b', line: 0, column: 3, at: '`' },
	{ name: 'unclosed component', source: '<Lonely>\ntext', line: 0, column: 1, at: '<Lonely>' },
	{ name: 'blank line in component children', source: '<Note>\na\n\nb\n</Note>', line: 2, column: 1, at: '' },
	{ name: 'nesting past 16', source: nest(17), line: 0, column: nest(16).length, at: '*a' },
	{ name: 'link with no text', source: 'a [](x)', line: 0, column: 3, at: '[]' },
	{ name: 'link with only an empty image', source: '[![](i.png)](x)', line: 0, column: 1, at: '[![' },
	{ name: 'prop expression (operator)', source: '<Note a={a + b} />', line: 0, column: 9, at: '{a + b}' },
	{ name: 'prop expression (call)', source: '<Note a={f()} />', line: 0, column: 9, at: '{f()}' },
	{ name: 'identifier not imported', source: '<Note a={nope} />', line: 0, column: 9, at: '{nope}' },
	{ name: 'identifier for href', source: '<Note href={x} />', line: 0, column: 12, at: '{x}' },
	{ name: 'bad prop name', source: '<Note 1a="x" />', line: 0, column: 7, at: '1a' },
	{ name: 'reserved prop name', source: '<Note children="x" />', line: 0, column: 7, at: 'children' },
	{ name: 'directive prop', source: '<Note on:click="x" />', line: 0, column: 7, at: 'on:click' },
	{ name: 'spread prop', source: '<Note {...rest} />', line: 0, column: 7, at: '{...' },
	{ name: 'reserved component name', source: '<Smr__X />', line: 0, column: 2, at: 'Smr__X' },
	{ name: 'member component', source: '<A.B />', line: 0, column: 2, at: 'A.B' },
	{ name: 'second script', source: '<script>\n</script>\n\n<script>\n</script>', line: 3, column: 1, at: '<script>' },
	{ name: 'second style', source: '<style>\n</style>\n\n<style>\n</style>', line: 3, column: 1, at: '<style>' },
	{ name: 'script attribute', source: '<script context="module">\n</script>', line: 0, column: 9, at: 'context' },
	{ name: 'dynamic import', source: script("import('x').then();"), line: 1, column: 1, at: 'import(' },
	{ name: 'statement after an import', source: script("import a from './a.js'; fetch();"), line: 1, column: 25, at: 'fetch' },
	{ name: 'statement on the next line', source: script("import a from './a.js'\nfetch()"), line: 2, column: 1, at: 'fetch' },
	{ name: 'code in a template literal', source: script("import a from './a.js';\n`${fetch()}`;"), line: 2, column: 1, at: '`${' },
	{ name: 'data: specifier', source: script("import a from 'data:text/javascript,1';"), line: 1, column: 15, at: "'data:" },
	{ name: 'https: specifier', source: script("import a from 'https://x.dev/a.js';"), line: 1, column: 15, at: "'https:" },
	{ name: 'protocol-relative specifier', source: script("import a from '//evil.example/x.js';"), line: 1, column: 15, at: "'//" },
	{ name: 'absolute specifier', source: script("import a from '/abs.js';"), line: 1, column: 15, at: "'/abs" },
	{ name: 'built-in specifier', source: script("import a from 'fs';"), line: 1, column: 15, at: "'fs'" },
	{ name: 'reserved import name', source: script("import metadata from './m.js';"), line: 1, column: 8, at: 'metadata' },
	{ name: 'unbalanced ( in a URL', source: 'see [a](f(x)', line: 0, column: 8, at: '(f(x)' },
	{ name: 'table without a leading pipe', source: 'a | b\n--- | ---', line: 1, column: 1, at: '--- | ---' },
	{ name: 'ordered list not starting at 1', source: 'intro\n3. three', line: 1, column: 1, at: '3.' },
	{ name: 'ordered list skipping a number', source: 'intro\n1. a\n3. c', line: 2, column: 1, at: '3.' },
	{ name: 'lazy quote continuation', source: '> quoted\ncontinued', line: 1, column: 1, at: 'continued' },
	{ name: 'rule of four dashes', source: '----', line: 0, column: 1, at: '----' },
	{ name: 'rule of stars', source: '***', line: 0, column: 1, at: '***' },
	{ name: 'rule of underscores', source: '___', line: 0, column: 1, at: '___' },
	{ name: 'closing hashes', source: '## Title ##', line: 0, column: 10, at: '##' },
	{ name: 'plus list marker', source: '+ item', line: 0, column: 1, at: '+ ' },
	{ name: 'indented code', source: 'intro\n\n    code', line: 2, column: 1, at: '    code' },
	{ name: 'blank line inside a list', source: 'intro\n- a\n\n- b', line: 2, column: 1, at: '' },
	{ name: 'block syntax in component children', source: '<Note>\n- a\n</Note>', line: 1, column: 1, at: '- a' },
	{ name: 'trailing spaces after a rule', source: '---  ', line: 0, column: 4, at: '  ' },
	{ name: 'trailing spaces after a component', source: '<Note />  ', line: 0, column: 9, at: '  ' },
	{ name: 'trailing spaces after a style', source: '<style>\n</style>  ', line: 1, column: 9, at: '  ' },
	{ name: 'trailing spaces on a fence', source: '```ts  \nx\n```', line: 0, column: 6, at: '  ' },
	{ name: 'tab before a list marker', source: 'intro\n- a\n\t- b', line: 2, column: 1, at: '\t- b' },
	{ name: 'spaced thematic break', source: '- - -', line: 0, column: 1, at: '- - -' },
	{ name: 'underscore thematic break with spaces', source: '_ _ _', line: 0, column: 1, at: '_ _ _' },
	{ name: 'tabbed thematic break', source: '-\t-\t-', line: 0, column: 1, at: '-\t-' },
	{ name: 'star thematic break with spaces', source: '* * *', line: 0, column: 1, at: '* * *' },
	{ name: 'indented continuation after a blank line in a list', source: 'intro\n- a\n\n  b', line: 2, column: 1, at: '' },
	{ name: 'indented marker after a blank line in a list', source: 'intro\n- a\n\n  - b', line: 2, column: 1, at: '' },
	{ name: 'tabbed marker after a blank line in a list', source: 'intro\n- a\n\n\t- b', line: 2, column: 1, at: '' },
	{ name: 'unmatched ( before a space in a URL', source: 'x [a](b(c) more', line: 0, column: 6, at: '(b(c)' },
	{ name: 'tab at a block start', source: 'intro\n\n\tcode', line: 2, column: 1, at: '\tcode' },
	{ name: 'indented list marker', source: 'intro\n\n  - a', line: 2, column: 3, at: '- a' },
	{ name: 'indented heading', source: 'intro\n\n  ## h', line: 2, column: 3, at: '## h' },
	{ name: 'indented marker in a paragraph', source: 'a\n  - b', line: 1, column: 3, at: '- b' },
	{ name: 'indented rule in a list', source: 'intro\n- a\n  ---', line: 2, column: 3, at: '---' },
	{ name: 'parenthesis ordered marker', source: '1) a', line: 0, column: 1, at: '1)' },
	{ name: 'spaces then a tab at a block start', source: 'intro\n\n \tcode', line: 2, column: 1, at: ' \tcode' },
	{ name: 'heading inside a list item', source: 'intro\n- # h', line: 1, column: 3, at: '# h' },
	{ name: 'quote inside a list item', source: 'intro\n- > q', line: 1, column: 3, at: '> q' },
	{ name: 'empty nested item', source: 'intro\n- -', line: 1, column: 3, at: '-' },
	{ name: 'nested item on the same line', source: 'intro\n- - - item', line: 1, column: 3, at: '- - item' },
	{ name: 'heading inside an ordered item', source: 'intro\n1. # h', line: 1, column: 4, at: '# h' },
	{ name: 'four-space marker in a paragraph', source: 'a\n    - b', line: 1, column: 5, at: '- b' },
	{ name: 'parent segment in a package subpath', source: script("import a from 'pkg/../../x.js';"), line: 1, column: 15, at: "'pkg/" }
];

/** URLs every link, image and URL prop must reject: unsafe schemes in any case, behind controls or split by them. */
export const UNSAFE_URLS: readonly string[] = [
	'javascript:alert(1)',
	'JavaScript:alert(1)',
	'VBScript:msgbox(1)',
	'DATA:text/html,x',
	' javascript:alert(1)',
	'\x01javascript:alert(1)',
	'java\tscript:alert(1)',
	'jav\nascript:alert(1)'
];

/**
 * Constructs that parse but that rendering must reject, in the same shape as `INJECTIONS`: unsafe URLs in links,
 * images and URL props. An identifier URL prop is rejected earlier, by the parser (see "identifier for href").
 * The list ends with a paragraph, so a list of its kind after it is never joined to it by a blank line. The
 * component name is one the generator uses. None
 * relies on `mailto` being refused for images, since generated documents use `mailto` images.
 */
export const RENDER_INJECTIONS: readonly Injection[] = [
	{ name: 'javascript: link', source: 'see [a](javascript:alert(1))', line: 0, column: 5, at: '[a]' },
	{ name: 'mixed-case vbscript: link', source: 'a [b *c*](VbScript:x) d', line: 0, column: 3, at: '[b' },
	{ name: 'data: image', source: '![x](DATA:text/html,x)', line: 0, column: 1, at: '![x]' },
	{ name: 'file: image', source: 'see ![x](file:///etc/passwd)', line: 0, column: 5, at: '![x]' },
	{ name: 'image inside a link', source: '[a ![i](javascript:x)](/ok)', line: 0, column: 4, at: '![i]' },
	{ name: 'unsafe link in a list', source: 'intro\n- a [b](javascript:x)\n\noutro', line: 1, column: 5, at: '[b]' },
	{ name: 'unsafe link in a heading', source: '## a [b](javascript:x)', line: 0, column: 6, at: '[b]' },
	{ name: 'unsafe link in a quote', source: '> a [b](javascript:x)', line: 0, column: 5, at: '[b]' },
	{ name: 'unsafe link in component children', source: '<Note>a [b](javascript:x)</Note>', line: 0, column: 9, at: '[b]' },
	{ name: 'javascript: href prop', source: '<Note href="javascript:x" />', line: 0, column: 12, at: '"javascript' },
	{ name: 'data: src prop', source: "<Note src='data:x' />", line: 0, column: 11, at: "'data:" },
	{ name: 'vbscript: src prop', source: '<Note\n\tsrc="vbscript:x" />', line: 1, column: 6, at: '"vbscript:' }
];

export type Wrapped = { source: string; eol: '\n' | '\r\n'; bom: boolean };

/** Rewrites LF source the way a file may arrive: with CRLF line ends, a leading BOM, both or neither. */
export function wrap(next: Random, source: string): Wrapped {
	const eol = pick(next, ['\n', '\r\n'] as const);
	const bom = oneIn(next, 3);
	return { source: (bom ? '\uFEFF' : '') + source.replace(/\n/g, eol), eol, bom };
}
