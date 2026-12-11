/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { MarkdownError } from '../src/entities/MarkdownError.js';
import type { MarkdownOptions } from '../src/entities/options.js';
import { DEFAULT_ELEMENTS } from '../src/domain/elements.js';
import { GROUP_ELEMENTS } from '../src/domain/layout.js';
import { RESERVED_WORDS, validateOptions } from '../src/domain/options.js';

const KINDS = Object.keys(DEFAULT_ELEMENTS).join(', ');
const KEYS = 'include, exclude, elements, components, layout, frontmatter, headingLevels, allowedSchemes, urlProps';
const PROP = '/^[A-Za-z_$][\\w$]*$/';
const COMPONENT = '/^[A-Z][A-Za-z0-9_]*$/';

function thrown(run: () => unknown): MarkdownError {
	try {
		run();
	} catch (error) {
		if (error instanceof MarkdownError) return error;
		throw error;
	}
	throw new Error('Expected a MarkdownError, but nothing was thrown.');
}

/** The message `validateOptions` throws for `options`, after checking the error sits at `<options>:1:1`. */
function message(options: unknown): string {
	const error = thrown(() => validateOptions(options as MarkdownOptions));
	expect([error.file, error.line, error.column]).toEqual(['<options>', 1, 1]);
	return error.message;
}

const base = (over: Record<string, unknown>) => ({ include: '**/*.md', ...over });

describe('validateOptions: success', () => {
	it('accepts the smallest options', () => {
		expect(() => validateOptions({ include: 'src/**/*.md' })).not.toThrow();
	});

	it('accepts every include and exclude form', () => {
		for (const include of ['a', /a/, ['a', /b/], [/b/], (id: string) => id.endsWith('.md')]) {
			expect(() => validateOptions({ include })).not.toThrow();
		}
		for (const exclude of [undefined, 'a', /a/, ['a', /b/], []]) {
			expect(() => validateOptions({ include: 'a', exclude })).not.toThrow();
		}
	});

	it('accepts a full set of valid options', () => {
		const options: MarkdownOptions<{ title: string }> = {
			include: ['src/**/*.md'],
			exclude: /draft/,
			elements: {
				body: { tag: 'article' },
				paragraph: { tag: 'p' },
				heading: { tag: 'anything' },
				list: { tag: 'ol' },
				group: { tag: 'x' },
				lead: { component: 'Lead', from: '$lib/Lead.svelte' },
				link: { component: 'Link', from: '@scope/ui', export: 'Link' },
				image: { component: 'Image', from: './Image.svelte', export: '$img' }
			},
			components: { Note: { from: '../Note.svelte' }, Callout_2: { from: 'ui-kit/x', export: '_Callout' } },
			layout: [() => []],
			frontmatter: (fields) => ({ title: fields.get('title')?.value ?? '' }),
			headingLevels: { min: 1, max: 6 },
			allowedSchemes: { link: ['https', 'web+app', 'a.b-c1'], image: [] },
			urlProps: ['href', 'src', 'poster', '$x']
		};
		expect(() => validateOptions(options)).not.toThrow();
	});

	it('accepts every allowed tag for each kind, and the default tags', () => {
		for (const [kind, target] of Object.entries(DEFAULT_ELEMENTS)) {
			expect(() => validateOptions(base({ elements: { [kind]: target } }))).not.toThrow();
		}
		for (const kind of ['body', 'lead', 'paragraph', 'quote', 'codeBlock']) {
			for (const tag of GROUP_ELEMENTS) expect(() => validateOptions(base({ elements: { [kind]: { tag } } }))).not.toThrow();
		}
	});

	it('accepts empty lists and an empty allowedSchemes object', () => {
		expect(() => validateOptions(base({ layout: [], urlProps: [], allowedSchemes: {}, elements: {}, components: {} }))).not.toThrow();
	});
});

describe('validateOptions: the options object', () => {
	it.each([
		[null, 'null'],
		[undefined, 'undefined'],
		['a', '"a"'],
		[1, '1'],
		[[], 'an array'],
		[() => 1, 'a function']
	])('rejects %j', (value, found) => {
		expect(message(value)).toBe(`Expected the options to be an object, but found ${found}.`);
	});

	it('rejects an unknown key', () => {
		expect(message(base({ element: {} }))).toBe(`Expected only known options (${KEYS}), but found "element".`);
	});
});

describe('validateOptions: include and exclude', () => {
	it.each([
		[undefined, 'undefined'],
		[1, '1'],
		[null, 'null'],
		[{}, 'an object'],
		[[], 'an array'],
		[['a', 1], 'an array'],
		[[() => true], 'an array']
	])('rejects include %j', (include, found) => {
		expect(message({ include })).toBe(`Expected include to be a glob, a RegExp, a non-empty list of them or a function, but found ${found}.`);
	});

	it.each([
		[null, 'null'],
		[() => true, 'a function'],
		[[/a/, 2], 'an array'],
		[true, 'true']
	])('rejects exclude %j', (exclude, found) => {
		expect(message(base({ exclude }))).toBe(`Expected exclude to be a glob, a RegExp or a list of them, but found ${found}.`);
	});
});

describe('validateOptions: elements', () => {
	it('rejects elements that is not an object', () => {
		expect(message(base({ elements: [] }))).toBe('Expected elements to be an object, but found an array.');
		expect(message(base({ elements: null }))).toBe('Expected elements to be an object, but found null.');
	});

	it('rejects an unknown element kind', () => {
		expect(message(base({ elements: { table: { tag: 'table' } } }))).toBe(
			`Expected an element kind from ${KINDS}, but found "table".`
		);
	});

	it.each([
		[null, 'null'],
		['p', '"p"'],
		[{}, 'an object'],
		[{ tag: 'p', component: 'P', from: './P.svelte' }, 'an object']
	])('rejects the target %j', (target, found) => {
		expect(message(base({ elements: { paragraph: target } }))).toBe(
			`Expected elements.paragraph to be { tag } or { component, from }, but found ${found}.`
		);
	});

	it('rejects a tag outside the allowed list, naming the list', () => {
		expect(message(base({ elements: { paragraph: { tag: 'script' } } }))).toBe(
			`Expected the tag for paragraph to be one of p, ${[...GROUP_ELEMENTS].join(', ')}, but found "script".`
		);
		expect(message(base({ elements: { link: { tag: 'section' } } }))).toBe(
			'Expected the tag for link to be one of a, but found "section".'
		);
		expect(message(base({ elements: { image: { tag: 'img onerror=x' } } }))).toBe(
			'Expected the tag for image to be one of img, but found "img onerror=x".'
		);
	});

	it('rejects a tag that is not a string, even for a kind that ignores its tag', () => {
		expect(message(base({ elements: { heading: { tag: 2 } } }))).toBe('Expected elements.heading.tag to be a string, but found 2.');
		expect(message(base({ elements: { paragraph: { tag: null } } }))).toBe('Expected elements.paragraph.tag to be a string, but found null.');
	});

	it('rejects an element component name given as a list holding a valid name', () => {
		expect(message(base({ elements: { lead: { component: ['Lead'], from: './L.svelte' } } }))).toBe(
			`Expected elements.lead.component to be a name matching ${COMPONENT}, but found an array.`
		);
	});

	it.each(['lead', 'P x', 'Smr-x', ''])('rejects the element component name %j', (component) => {
		expect(message(base({ elements: { lead: { component, from: './L.svelte' } } }))).toBe(
			`Expected elements.lead.component to be a name matching ${COMPONENT}, but found ${JSON.stringify(component)}.`
		);
	});

	it('rejects a component target with a non-string name', () => {
		expect(message(base({ elements: { lead: { component: 1, from: './L.svelte' } } }))).toBe(
			`Expected elements.lead.component to be a name matching ${COMPONENT}, but found 1.`
		);
	});

	it.each([
		'https://x.dev/a.js',
		'//evil/x.js',
		'/abs.js',
		'fs',
		'node:fs',
		'data:text/javascript,1',
		'Upper/x',
		'pkg/../x',
		'@scope',
		''
	])('rejects the element from %j, as post imports do', (from) => {
		expect(message(base({ elements: { lead: { component: 'Lead', from } } }))).toBe(
			`Expected elements.lead.from to be a relative, alias or package import, but found ${JSON.stringify(from)}.`
		);
	});

	it('rejects a from that is not a string', () => {
		expect(message(base({ elements: { lead: { component: 'Lead', from: 1 } } }))).toBe(
			'Expected elements.lead.from to be a relative, alias or package import, but found 1.'
		);
		expect(message(base({ elements: { lead: { component: 'Lead' } } }))).toBe(
			'Expected elements.lead.from to be a relative, alias or package import, but found undefined.'
		);
	});

	it.each(['1a', 'a-b', 'a b', 'x;alert(1)', '', 'default', 'class', 'await', 'let'])('rejects the element export %j', (name) => {
		expect(message(base({ elements: { lead: { component: 'Lead', from: './L.svelte', export: name } } }))).toBe(
			`Expected elements.lead.export to be an identifier matching ${PROP} that is not a reserved word, but found ${JSON.stringify(name)}.`
		);
	});

	it('rejects an export, a scheme or a URL prop given as a list holding a valid name', () => {
		expect(message(base({ components: { Note: { from: './N.svelte', export: ['Named'] } } }))).toContain('found an array');
		expect(message(base({ allowedSchemes: { link: [['https']] } }))).toContain('allowedSchemes.link');
		expect(message(base({ urlProps: [['href']] }))).toContain('urlProps');
	});

	it('rejects an export that is not a string', () => {
		expect(message(base({ elements: { lead: { component: 'Lead', from: './L.svelte', export: 3 } } }))).toBe(
			`Expected elements.lead.export to be an identifier matching ${PROP} that is not a reserved word, but found 3.`
		);
	});
});

describe('validateOptions: components', () => {
	it('rejects components that is not an object', () => {
		expect(message(base({ components: 'Note' }))).toBe('Expected components to be an object, but found "Note".');
	});

	it.each(['note', '1A', 'A-b', 'A.B', 'A b', ''])('rejects the components name %j', (name) => {
		expect(message(base({ components: { [name]: { from: './N.svelte' } } }))).toBe(
			`Expected a components name matching ${COMPONENT}, but found ${JSON.stringify(name)}.`
		);
	});

	it('rejects an entry that is not an object', () => {
		expect(message(base({ components: { Note: './N.svelte' } }))).toBe(
			'Expected components.Note to be { from, export? }, but found "./N.svelte".'
		);
		expect(message(base({ components: { Note: null } }))).toBe('Expected components.Note to be { from, export? }, but found null.');
	});

	it('rejects a bad from and an injected export name', () => {
		expect(message(base({ components: { Note: { from: 'https://x.dev/n.js' } } }))).toBe(
			'Expected components.Note.from to be a relative, alias or package import, but found "https://x.dev/n.js".'
		);
		expect(message(base({ components: { Note: { from: './N.svelte', export: 'x } from "evil"; import { y' } } }))).toBe(
			`Expected components.Note.export to be an identifier matching ${PROP} that is not a reserved word, but found "x } from \\"evil\\"; import { y".`
		);
	});
});

describe('validateOptions: layout and frontmatter', () => {
	it('rejects a layout that is not a list of functions', () => {
		expect(message(base({ layout: () => [] }))).toBe('Expected layout to be a list of rule functions, but found a function.');
		expect(message(base({ layout: [() => [], 'rule'] }))).toBe('Expected layout to be a list of rule functions, but found an array.');
	});

	it('rejects a frontmatter validator that is not a function', () => {
		expect(message(base({ frontmatter: {} }))).toBe('Expected frontmatter to be a validator function, but found an object.');
		expect(message(base({ frontmatter: null }))).toBe('Expected frontmatter to be a validator function, but found null.');
	});
});

describe('validateOptions: headingLevels', () => {
	it.each([
		[3, 2],
		[0, 3],
		[2, 7],
		[1.5, 3],
		['2', 3]
	])('rejects min %j and max %j', (min, max) => {
		expect(message(base({ headingLevels: { min, max } }))).toBe(
			`Expected headingLevels min and max to be whole numbers from 1 to 6 with min <= max, but found ${min} and ${max}.`
		);
	});

	it('rejects headingLevels that is not an object', () => {
		expect(message(base({ headingLevels: [2, 3] }))).toBe('Expected headingLevels to be { min, max }, but found an array.');
		expect(message(base({ headingLevels: null }))).toBe('Expected headingLevels to be { min, max }, but found null.');
	});
});

describe('validateOptions: allowedSchemes and urlProps', () => {
	it('rejects allowedSchemes that is not an object', () => {
		expect(message(base({ allowedSchemes: ['https'] }))).toBe('Expected allowedSchemes to be { link?, image? }, but found an array.');
	});

	it.each([
		['link', 'https'],
		['link', ['https:']],
		['image', ['HTTPS']],
		['image', ['1x']],
		['link', [1]],
		['image', ['']],
		['link', ['a b']]
	])('rejects allowedSchemes.%s %j', (key, list) => {
		const found = typeof list === 'string' ? JSON.stringify(list) : 'an array';
		expect(message(base({ allowedSchemes: { [key]: list } }))).toBe(
			`Expected allowedSchemes.${key} to be a list of lowercase schemes without ":", but found ${found}.`
		);
	});

	it.each([
		['link', 'javascript'],
		['link', 'VBScript'],
		['image', 'data'],
		['image', 'file'],
		['link', 'blob'],
		['image', 'JAVASCRIPT']
	])('refuses the unsafe scheme allowedSchemes.%s %j', (key, scheme) => {
		expect(message(base({ allowedSchemes: { [key]: ['https', scheme] } }))).toBe(
			`Expected allowedSchemes.${key} to leave out javascript, vbscript, data, file and blob, but found ${JSON.stringify(scheme)}.`
		);
	});

	it.each([['href'], [['1a']], [['a-b']], [[1]], [['']]])('rejects urlProps %j', (urlProps) => {
		const found = typeof urlProps === 'string' ? '"href"' : 'an array';
		expect(message(base({ urlProps }))).toBe(`Expected urlProps to be a list of prop names matching ${PROP}, but found ${found}.`);
	});
});

describe('RESERVED_WORDS', () => {
	it('lists the reserved words of strict-mode modules', () => {
		expect([...RESERVED_WORDS].sort()).toEqual(
			[
				'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do',
				'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'implements', 'import',
				'in', 'instanceof', 'interface', 'let', 'new', 'null', 'package', 'private', 'protected', 'public',
				'return', 'static', 'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while',
				'with', 'yield', 'arguments', 'eval'
			].sort()
		);
	});

	it('rejects each of them as an export name', () => {
		for (const word of RESERVED_WORDS) {
			expect(message(base({ components: { Note: { from: './N.svelte', export: word } } }))).toContain(`found "${word}"`);
		}
	});
});
