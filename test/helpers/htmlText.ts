/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { parseFragment, type DefaultTreeAdapterMap, type ParserError } from 'parse5';
import { collapse } from '../fuzz/generate.js';

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];

/** Elements read as one block each. `pre` keeps its text exactly; the rest collapse whitespace. */
const BLOCKS = new Set(['p', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'dt', 'dd', 'blockquote', 'pre']);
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

function collect(node: Node, out: string[]): void {
	if (!isElement(node)) return;
	if (node.tagName === 'pre') {
		out.push(textOf(node));
	} else if (BLOCKS.has(node.tagName) || attribute(node, COMPONENT_ROOT) !== undefined) {
		out.push(collapse(textOf(node)));
	} else {
		for (const child of node.childNodes) collect(child, out);
	}
}

/**
 * The text of each outermost block in `html`, in document order: `p`, `h2` to `h6`, `li`, `dt`, `dd`,
 * `blockquote`, `pre` and any element marked `data-block`. Entities are decoded, image alt text counts as text,
 * and whitespace collapses to one space per block, except in `pre`. Throws on any HTML parse error.
 */
export function blockTexts(html: string): string[] {
	const fragment = parseFragment(html, {
		onParseError(error: ParserError) {
			throw new Error(`Malformed HTML at ${error.startLine}:${error.startCol}: ${error.code}`);
		}
	});
	const out: string[] = [];
	for (const child of fragment.childNodes) collect(child, out);
	return out;
}
