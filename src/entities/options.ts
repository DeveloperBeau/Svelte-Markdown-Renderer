/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Component } from 'svelte';
import type { ElementKind, ElementTarget } from './elements.js';
import type { LayoutRule } from './layout.js';

/** Frontmatter fields in source order: each key maps to its raw string value and the 1-based line it sits on. */
export type FrontmatterFields = ReadonlyMap<string, { value: string; line: number }>;

/** Turns the parsed frontmatter into the caller's own typed data, throwing `MarkdownError` when it is invalid. */
export type FrontmatterValidator<T> = (fields: FrontmatterFields, file: string) => T;

/** Globs (resolved against the Vite root) and regular expressions, as Vite's `createFilter` takes them. */
export type FilterPattern = string | RegExp | readonly (string | RegExp)[];

/**
 * The options of `svelteMarkdown` and `compileMarkdown`.
 *
 * - `include` picks the `.md` files to compile: patterns, or a predicate given each absolute id. `exclude` removes
 *   files from it.
 * - `elements` maps element kinds to tags or components (the rest stay `DEFAULT_ELEMENTS`), and `components` lists
 *   the components a post may use without importing them.
 * - `layout` rules reshape the top-level blocks in order. `frontmatter` turns the fields into the metadata; without
 *   it the metadata is an object of the raw strings.
 * - `headingLevels` (default 2 to 3) limits the `#` levels a post may use. `allowedSchemes` replaces the default
 *   URL schemes for links and images, and `urlProps` (default `href` and `src`) names the component props checked
 *   as URLs: `src` against the image schemes, any other against the link schemes.
 */
export type MarkdownOptions<T = Record<string, string>> = {
	include: FilterPattern | ((id: string) => boolean);
	exclude?: FilterPattern;
	elements?: Partial<Record<ElementKind, ElementTarget>>;
	components?: Record<string, { from: string; export?: string }>;
	layout?: readonly LayoutRule[];
	frontmatter?: FrontmatterValidator<T>;
	headingLevels?: { min: number; max: number };
	allowedSchemes?: { link?: readonly string[]; image?: readonly string[] };
	urlProps?: readonly string[];
};

/** What importing a compiled `.md` file gives: the page component and its metadata. */
export type MarkdownModule<T = Record<string, string>> = { default: Component; metadata: T };
