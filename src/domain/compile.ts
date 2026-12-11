/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MarkdownOptions } from '../entities/options.js';
import { DEFAULT_ELEMENTS } from './elements.js';
import { splitFrontmatter } from './frontmatter.js';
import { applyLayout } from './layout.js';
import { frontmatterMetadata } from './metadataModule.js';
import { validateOptions } from './options.js';
import { parseMarkdown } from './parse.js';
import { renderSvelte } from './render.js';
import { DEFAULT_SCHEMES } from './url.js';

/** The heading levels a post may use when the options name none. */
const DEFAULT_HEADING_LEVELS = { min: 2, max: 3 };
/** The component props checked as URLs when the options name none. */
const DEFAULT_URL_PROPS: readonly string[] = ['href', 'src'];

/**
 * Compiles one `.md` file to Svelte 5 source: validates `options`, splits the frontmatter into metadata, parses
 * the body (positions count from the top of the file), applies the layout rules and renders the result. Element
 * targets and schemes not given fall back to `DEFAULT_ELEMENTS` and the default schemes. Throws a `MarkdownError`
 * on the first problem, including anything other than a `MarkdownError` that the frontmatter validator throws.
 */
export function compileMarkdown<T>(source: string, file: string, options: MarkdownOptions<T>): string {
	validateOptions(options);
	const { fields, body, bodyStartLine } = splitFrontmatter(source, file);
	const metadata = frontmatterMetadata(fields, file, options.frontmatter);
	const headingLevels = options.headingLevels ?? DEFAULT_HEADING_LEVELS;
	const doc = parseMarkdown(body, file, bodyStartLine, { headingLevels });
	// Stryker disable next-line ArrayDeclaration: imports are only searched for a binding's `local`, which a string entry never has, so no test can tell [] from ["x"].
	const nodes = applyLayout(doc.blocks, options.layout ?? [], file, { headingLevels, imports: doc.script?.imports ?? [] });
	const elements = { ...DEFAULT_ELEMENTS, ...options.elements };
	const components = new Map(Object.entries(options.components ?? {}));
	const allowedSchemes = {
		link: options.allowedSchemes?.link ?? DEFAULT_SCHEMES.link,
		image: options.allowedSchemes?.image ?? DEFAULT_SCHEMES.image
	};
	const urlProps = options.urlProps ?? DEFAULT_URL_PROPS;
	return renderSvelte(doc, nodes, { elements, components, allowedSchemes, urlProps, metadata }, file);
}
