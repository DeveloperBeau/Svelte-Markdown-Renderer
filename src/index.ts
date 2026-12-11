/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export { svelteMarkdown } from './infrastructure/vitePlugin.js';
export { compileMarkdown } from './domain/compile.js';
export { DEFAULT_ELEMENTS } from './domain/elements.js';
export { splitFrontmatter } from './domain/frontmatter.js';
export { applyLayout, leadParagraph, wrapSections } from './domain/layout.js';
export { metadataModule } from './domain/metadataModule.js';
export { validateOptions } from './domain/options.js';
export { parseMarkdown } from './domain/parse.js';
export { isSafeUrl } from './domain/url.js';
export { MarkdownError } from './entities/MarkdownError.js';
export type { ElementKind, ElementTarget } from './entities/elements.js';
export type { LayoutLimits } from './domain/layout.js';
export type { LayoutNode, LayoutRule } from './entities/layout.js';
export type { FrontmatterFields, FrontmatterValidator, MarkdownModule, MarkdownOptions } from './entities/options.js';
export type { Block, Inline, MarkdownDocument, ScriptImport } from './entities/tree.js';
