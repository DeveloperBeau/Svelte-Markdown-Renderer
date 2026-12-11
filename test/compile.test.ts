/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import type { LayoutRule } from '../src/entities/layout.js';
import { MarkdownError } from '../src/entities/MarkdownError.js';
import type { FrontmatterFields, MarkdownOptions } from '../src/entities/options.js';
import { compileMarkdown } from '../src/domain/compile.js';
import { leadParagraph } from '../src/domain/layout.js';
import { validateOptions } from '../src/domain/options.js';
import { blockTexts } from './helpers/htmlText.js';
import { renderGenerated, useRenderCleanup } from './helpers/renderGenerated.js';

useRenderCleanup();

const FILE = '/site/src/post.md';
const OPTIONS: MarkdownOptions = { include: '**/*.md' };

function thrown(run: () => unknown): unknown {
	try {
		run();
	} catch (error) {
		return error;
	}
	throw new Error('Expected a throw, but nothing was thrown.');
}

/** The markup after the two script elements. */
function markup(svelte: string): string {
	return svelte.slice(svelte.lastIndexOf('</script>\n') + '</script>\n'.length);
}

describe('compileMarkdown: success', () => {
	it('compiles frontmatter and body into a page that renders', async () => {
		const svelte = compileMarkdown('---\ntitle: Hello\n---\n## Heading\n\nSome *text*.', FILE, OPTIONS);
		expect(svelte).toContain('\texport const metadata = {"title":"Hello"};\n');
		expect(markup(svelte)).toBe('<div><h2>{"Heading"}</h2>\n<p>{"Some "}<em>{"text"}</em>{"."}</p></div>\n');
		const [page] = await renderGenerated([svelte]);
		expect(page?.warnings).toEqual([]);
		expect(page?.metadata).toEqual({ title: 'Hello' });
		expect(blockTexts(page?.body as string)).toEqual(['Heading', 'Some text.']);
	});

	it('gives {} metadata without frontmatter, and the validator value with one', () => {
		expect(compileMarkdown('a', FILE, OPTIONS)).toContain('\texport const metadata = {};\n');
		const calls: [FrontmatterFields, string][] = [];
		const frontmatter = (fields: FrontmatterFields, file: string) => {
			calls.push([fields, file]);
			return { n: fields.size };
		};
		expect(compileMarkdown('---\na: 1\n---\nb', FILE, { ...OPTIONS, frontmatter })).toContain('\texport const metadata = {"n":1};\n');
		expect(calls).toEqual([[new Map([['a', { value: '1', line: 2 }]]), FILE]]);
	});

	it('reports body errors at their line in the whole file, after the frontmatter', () => {
		expect(thrown(() => compileMarkdown('---\na: 1\n---\n\nok\n\n<div>', FILE, OPTIONS))).toMatchObject({ file: FILE, line: 7, column: 1 });
		expect(thrown(() => compileMarkdown('ok\n\n<div>', FILE, OPTIONS))).toMatchObject({ file: FILE, line: 3, column: 1 });
	});

	it('uses heading levels 2 to 3 by default, and the given levels for the parser and the layout', () => {
		expect(thrown(() => compileMarkdown('# One', FILE, OPTIONS))).toMatchObject({ file: FILE, line: 1, column: 1 });
		expect(thrown(() => compileMarkdown('#### Four', FILE, OPTIONS))).toMatchObject({ file: FILE, line: 1, column: 1 });
		expect(markup(compileMarkdown('# One', FILE, { ...OPTIONS, headingLevels: { min: 1, max: 1 } }))).toBe('<div><h1>{"One"}</h1></div>\n');
		const rule: LayoutRule = () => [{ kind: 'heading', level: 3, children: [], line: 1, column: 1 }];
		expect(thrown(() => compileMarkdown('a', FILE, { ...OPTIONS, layout: [rule], headingLevels: { min: 1, max: 2 } }))).toMatchObject({
			file: FILE,
			message: 'layout rule 0: Expected a heading level from 1 to 2, but found 3.'
		});
		expect(markup(compileMarkdown('a', FILE, { ...OPTIONS, layout: [rule] }))).toBe('<div><h3></h3></div>\n');
	});

	it('applies the layout rules in order', () => {
		expect(markup(compileMarkdown('a\n\nb', FILE, { ...OPTIONS, layout: [leadParagraph()] }))).toBe(
			'<div><p>{"a"}</p>\n<p>{"b"}</p></div>\n'
		);
		const lead = compileMarkdown('a\n\nb', FILE, { ...OPTIONS, layout: [leadParagraph()], elements: { lead: { tag: 'aside' } } });
		expect(markup(lead)).toBe('<div><aside>{"a"}</aside>\n<p>{"b"}</p></div>\n');
	});

	it('merges the given elements over the defaults', () => {
		const svelte = compileMarkdown('a *b*', FILE, { ...OPTIONS, elements: { paragraph: { component: 'P', from: '$lib/P.svelte' } } });
		expect(svelte).toContain('\timport Smr__paragraph from "$lib/P.svelte";\n');
		expect(markup(svelte)).toBe('<div><Smr__paragraph>{"a "}<em>{"b"}</em></Smr__paragraph></div>\n');
	});

	it('maps the given components', () => {
		const svelte = compileMarkdown('<Note />', FILE, { ...OPTIONS, components: { Note: { from: './Note.svelte', export: 'Note' } } });
		expect(svelte).toContain('\timport { Note as Smr__c_Note } from "./Note.svelte";\n');
		expect(thrown(() => compileMarkdown('<Note />', FILE, OPTIONS))).toMatchObject({
			file: FILE,
			message: 'Expected <Note> to be imported in the <script> or listed in components.'
		});
	});

	it('uses the default schemes, and replaces only the given list', () => {
		expect(thrown(() => compileMarkdown('[a](ftp://x)', FILE, OPTIONS))).toMatchObject({ file: FILE, line: 1, column: 1 });
		expect(() => compileMarkdown('[a](mailto:a@b.c) ![i](https://x)', FILE, OPTIONS)).not.toThrow();
		const link = { ...OPTIONS, allowedSchemes: { link: ['ftp'] } };
		expect(() => compileMarkdown('[a](ftp://x) ![i](https://x)', FILE, link)).not.toThrow();
		expect(thrown(() => compileMarkdown('[a](https://x)', FILE, link))).toBeInstanceOf(MarkdownError);
		const image = { ...OPTIONS, allowedSchemes: { image: ['data'] } };
		expect(() => compileMarkdown('[a](https://x) ![i](data:x)', FILE, image)).not.toThrow();
		expect(thrown(() => compileMarkdown('![i](https://x)', FILE, image))).toBeInstanceOf(MarkdownError);
	});

	it('checks href and src props by default, and only the given urlProps when set', () => {
		const components = { Note: { from: './Note.svelte' } };
		expect(thrown(() => compileMarkdown('<Note href="javascript:x" />', FILE, { ...OPTIONS, components }))).toMatchObject({
			file: FILE,
			line: 1,
			column: 12
		});
		expect(thrown(() => compileMarkdown('<Note src="mailto:a@b.c" />', FILE, { ...OPTIONS, components }))).toBeInstanceOf(MarkdownError);
		expect(() => compileMarkdown('<Note poster="javascript:x" />', FILE, { ...OPTIONS, components })).not.toThrow();
		const urlProps = ['poster'];
		expect(thrown(() => compileMarkdown('<Note poster="javascript:x" />', FILE, { ...OPTIONS, components, urlProps }))).toMatchObject({
			column: 14
		});
		expect(() => compileMarkdown('<Note href="javascript:x" />', FILE, { ...OPTIONS, components, urlProps })).not.toThrow();
	});
});

describe('compileMarkdown: failure', () => {
	it('throws the validateOptions error for invalid options', () => {
		const bad: unknown[] = [
			null,
			{},
			{ include: 'a', elements: { table: { tag: 'table' } } },
			{ include: 'a', headingLevels: { min: 3, max: 2 } },
			{ include: 'a', elements: { lead: { component: 'L', from: 'https://x/l.js' } } },
			{ include: 'a', components: { note: { from: './n.js' } } },
			{ include: 'a', components: { Note: { from: './n.js', export: 'a;b' } } }
		];
		for (const options of bad) {
			const expected = thrown(() => validateOptions(options as MarkdownOptions));
			const error = thrown(() => compileMarkdown('a', FILE, options as MarkdownOptions));
			expect(error).toBeInstanceOf(MarkdownError);
			expect(error).toEqual(expected);
			expect(error).toMatchObject({ file: '<options>' });
		}
	});

	it('wraps a validator TypeError as a MarkdownError at line 1, column 1', () => {
		const frontmatter = (fields: FrontmatterFields): { title: string } => {
			const title = fields.get('title');
			if (title === undefined) throw new TypeError('title is required');
			return { title: title.value };
		};
		const error = thrown(() => compileMarkdown('---\ndate: x\n---\nBody', FILE, { ...OPTIONS, frontmatter }));
		expect(error).toBeInstanceOf(MarkdownError);
		expect(error).toMatchObject({ file: FILE, line: 1, column: 1, message: 'frontmatter validator: title is required' });
	});

	it('keeps a validator MarkdownError with its position', () => {
		const frontmatter = (fields: FrontmatterFields, file: string) => {
			throw new MarkdownError(file, fields.get('date')?.line ?? 1, 7, 'Expected a date.');
		};
		expect(thrown(() => compileMarkdown('---\ntitle: a\ndate: x\n---\n', FILE, { ...OPTIONS, frontmatter }))).toMatchObject({
			file: FILE,
			line: 3,
			column: 7,
			message: 'Expected a date.'
		});
	});

	it('reports a frontmatter error before parsing the body', () => {
		expect(thrown(() => compileMarkdown('---\nnot a field\n---\n<div>', FILE, OPTIONS))).toMatchObject({ line: 2 });
	});
});
