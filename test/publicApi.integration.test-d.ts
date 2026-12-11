/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Component } from 'svelte';
import type { Plugin } from 'vite';
import { describe, expectTypeOf, it } from 'vitest';
import type * as Compiler from '../dist/compiler.js';
import type * as Frontmatter from '../dist/frontmatter.js';
import type * as Index from '../dist/index.js';

type Fields = ReadonlyMap<string, { value: string; line: number }>;
type Kind =
	| 'body'
	| 'lead'
	| 'group'
	| 'heading'
	| 'paragraph'
	| 'list'
	| 'listItem'
	| 'quote'
	| 'codeBlock'
	| 'rule'
	| 'strong'
	| 'em'
	| 'code'
	| 'link'
	| 'image';

describe('types exported from index and compiler', () => {
	it('exports the option, module, frontmatter and tree types', () => {
		expectTypeOf<Index.FrontmatterFields>().toEqualTypeOf<Fields>();
		expectTypeOf<Compiler.FrontmatterFields>().toEqualTypeOf<Fields>();
		expectTypeOf<Index.FrontmatterValidator<number>>().toEqualTypeOf<(fields: Fields, file: string) => number>();
		expectTypeOf<Compiler.FrontmatterValidator<number>>().toEqualTypeOf<(fields: Fields, file: string) => number>();
		expectTypeOf<Index.ElementKind>().toEqualTypeOf<Kind>();
		expectTypeOf<Compiler.ElementKind>().toEqualTypeOf<Kind>();
		expectTypeOf<Index.ElementTarget>().toEqualTypeOf<{ tag: string } | { from: string; export?: string }>();
		expectTypeOf<Compiler.ElementTarget>().toEqualTypeOf<Index.ElementTarget>();
		expectTypeOf<Index.MarkdownModule<{ title: string }>>().toEqualTypeOf<{ default: Component; metadata: { title: string } }>();
		expectTypeOf<Compiler.MarkdownModule<{ title: string }>>().toEqualTypeOf<Index.MarkdownModule<{ title: string }>>();
		expectTypeOf<Index.MarkdownModule>().toEqualTypeOf<{ default: Component; metadata: Record<string, string> }>();
		expectTypeOf<Index.LayoutRule>().toEqualTypeOf<(nodes: readonly Index.LayoutNode[]) => Index.LayoutNode[]>();
		expectTypeOf<Compiler.LayoutRule>().toEqualTypeOf<(nodes: readonly Compiler.LayoutNode[]) => Compiler.LayoutNode[]>();
		expectTypeOf<Index.LayoutNode>().toMatchTypeOf<Index.Block | { kind: 'group' | 'lead' }>();
		expectTypeOf<Compiler.LayoutNode>().toEqualTypeOf<Index.LayoutNode>();
		expectTypeOf<Index.Block['kind']>().toEqualTypeOf<'heading' | 'paragraph' | 'list' | 'quote' | 'codeBlock' | 'rule' | 'component'>();
		expectTypeOf<Compiler.Block>().toEqualTypeOf<Index.Block>();
		expectTypeOf<Index.Inline['kind']>().toEqualTypeOf<'text' | 'strong' | 'em' | 'code' | 'link' | 'image'>();
		expectTypeOf<Compiler.Inline>().toEqualTypeOf<Index.Inline>();
		expectTypeOf<Index.MarkdownDocument['blocks']>().toEqualTypeOf<Index.Block[]>();
		expectTypeOf<Compiler.MarkdownDocument>().toEqualTypeOf<Index.MarkdownDocument>();
		expectTypeOf<Compiler.MarkdownOptions<{ n: number }>>().toEqualTypeOf<Index.MarkdownOptions<{ n: number }>>();
		expectTypeOf<Index.ScriptImport>().toEqualTypeOf<{ local: string; imported: string | 'default'; from: string }>();
		expectTypeOf<Compiler.ScriptImport>().toEqualTypeOf<Index.ScriptImport>();
		expectTypeOf<Index.LayoutLimits>().toEqualTypeOf<{
			headingLevels: { min: number; max: number };
			imports: readonly Index.ScriptImport[];
		}>();
		expectTypeOf<Compiler.LayoutLimits>().toEqualTypeOf<Index.LayoutLimits>();
	});

	it('types the options by the validator result', () => {
		expectTypeOf<Index.MarkdownOptions<{ n: number }>['frontmatter']>().toEqualTypeOf<
			Index.FrontmatterValidator<{ n: number }> | undefined
		>();
		expectTypeOf<Index.MarkdownOptions['include']>().toEqualTypeOf<
			string | RegExp | readonly (string | RegExp)[] | ((id: string) => boolean)
		>();
		expectTypeOf<Index.MarkdownOptions['urlProps']>().toEqualTypeOf<readonly string[] | undefined>();
		expectTypeOf<{ include: '**/*.md' }>().toMatchTypeOf<Index.MarkdownOptions>();
		expectTypeOf<{ exclude: 'a' }>().not.toMatchTypeOf<Index.MarkdownOptions>();
	});
});

describe('runtime function types', () => {
	it('types the plugin and the compile functions', () => {
		expectTypeOf<typeof Index.svelteMarkdown<{ n: number }>>().toEqualTypeOf<(options: Index.MarkdownOptions<{ n: number }>) => Plugin>();
		expectTypeOf<typeof Compiler.compileMarkdown<{ n: number }>>().toEqualTypeOf<
			(source: string, file: string, options: Compiler.MarkdownOptions<{ n: number }>) => string
		>();
		expectTypeOf<typeof Compiler.metadataModule<{ n: number }>>().toEqualTypeOf<
			(source: string, file: string, options: Compiler.MarkdownOptions<{ n: number }>) => string
		>();
		expectTypeOf<typeof Index.compileMarkdown>().toEqualTypeOf<typeof Compiler.compileMarkdown>();
		expectTypeOf<typeof Compiler.isSafeUrl>().toEqualTypeOf<(url: string, allowed: readonly string[]) => boolean>();
	});
});

describe('types exported from frontmatter', () => {
	it('exports the frontmatter types and splitFrontmatter', () => {
		expectTypeOf<Frontmatter.FrontmatterFields>().toEqualTypeOf<Fields>();
		expectTypeOf<Frontmatter.FrontmatterValidator<string>>().toEqualTypeOf<(fields: Fields, file: string) => string>();
		expectTypeOf<ReturnType<typeof Frontmatter.splitFrontmatter>>().toEqualTypeOf<{
			fields: Fields | null;
			body: string;
			bodyStartLine: number;
		}>();
		expectTypeOf<InstanceType<typeof Frontmatter.MarkdownError>['line']>().toEqualTypeOf<number>();
	});
});
