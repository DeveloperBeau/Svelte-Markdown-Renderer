/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Every kind of element the renderer emits, each of which can be mapped to a tag or a component. */
export type ElementKind =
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

/**
 * What an element kind renders as: an HTML tag, or a component imported from `from` (its default export unless
 * `export` names another). `component` is the component's name, for reading the options; the import uses a
 * generated local name.
 */
export type ElementTarget = { tag: string } | { component: string; from: string; export?: string };

/** Tag names usable in a post without an import, each mapped to the module (and export) that provides it. */
export type ComponentMap = ReadonlyMap<string, { from: string; export?: string }>;

/**
 * What `renderSvelte` needs besides the document: element targets, mapped components, URL schemes, the component
 * props checked as URLs (`src` against the image schemes, any other against the link schemes) and metadata.
 */
export type RenderOptions = {
	elements: Readonly<Record<ElementKind, ElementTarget>>;
	components: ComponentMap;
	allowedSchemes: { link: readonly string[]; image: readonly string[] };
	urlProps: readonly string[];
	metadata: unknown;
};
