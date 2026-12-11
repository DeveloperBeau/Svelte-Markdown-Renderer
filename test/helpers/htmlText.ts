/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { parseFragment, type DefaultTreeAdapterMap, type ParserError } from 'parse5';
import { collapse } from '../fuzz/generate.js';

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];

/** Elements read as one block each, with whitespace collapsed. `pre` is a block too, read exactly. */
const BLOCKS = new Set(['p', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'dt', 'dd', 'blockquote']);
/** The attribute test fixture components put on their root, so the root reads as a block. */
const COMPONENT_ROOT = 'data-block';

function isElement(node: Node): node is Element {
	return 'tagName' in node;
}

function attribute(element: Element, name: string): string | undefined {
	return element.attrs.find((attr) => attr.name === name)?.value;
}

/** The text under `node`: text nodes and image alt text, in order. */
function textOf(node: Node): string {
	if (node.nodeName === '#text') return (node as DefaultTreeAdapterMap['textNode']).value;
	if (!isElement(node)) return '';
	if (node.tagName === 'img') return attribute(node, 'alt') ?? '';
	return node.childNodes.map(textOf).join('');
}

/** Tags read as extra blocks: `blocks` with whitespace collapsed, `exact` kept as written (like `pre`). */
export type BlockTags = { blocks?: readonly string[]; exact?: readonly string[] };

type Sets = { blocks: ReadonlySet<string>; exact: ReadonlySet<string> };

function collect(node: Node, sets: Sets, out: string[]): void {
	if (!isElement(node)) return;
	if (sets.exact.has(node.tagName)) {
		out.push(textOf(node));
	} else if (sets.blocks.has(node.tagName) || attribute(node, COMPONENT_ROOT) !== undefined) {
		out.push(collapse(textOf(node)));
	} else {
		for (const child of node.childNodes) collect(child, sets, out);
	}
}

/**
 * The text of each outermost block in `html`, in document order: `p`, `h2` to `h6`, `li`, `dt`, `dd`,
 * `blockquote`, `pre`, any element marked `data-block`, and the tags in `extra`. Entities are decoded, image alt
 * text counts as text, and whitespace collapses to one space per block, except in `pre` and `extra.exact` tags.
 * Throws on any HTML parse error.
 */
export function blockTexts(html: string, extra: BlockTags = {}): string[] {
	const fragment = parseFragment(html, {
		onParseError(error: ParserError) {
			throw new Error(`Malformed HTML at ${error.startLine}:${error.startCol}: ${error.code}`);
		}
	});
	const sets = { blocks: new Set(BLOCKS), exact: new Set(['pre']) };
	extra.blocks?.forEach((tag) => sets.blocks.add(tag));
	extra.exact?.forEach((tag) => sets.exact.add(tag));
	const out: string[] = [];
	for (const child of fragment.childNodes) collect(child, sets, out);
	return out;
}
