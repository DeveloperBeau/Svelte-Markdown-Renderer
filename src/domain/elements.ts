/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ElementKind, ElementTarget } from '../entities/elements.js';
import { GROUP_ELEMENTS } from './layout.js';

const DEFAULT_TAGS: Readonly<Record<ElementKind, string>> = {
	body: 'div',
	lead: 'p',
	group: 'section',
	heading: 'h2',
	paragraph: 'p',
	list: 'ul',
	listItem: 'li',
	quote: 'blockquote',
	codeBlock: 'pre',
	rule: 'hr',
	strong: 'strong',
	em: 'em',
	code: 'code',
	link: 'a',
	image: 'img'
};

/**
 * Plain HTML for every kind. A `heading`, `list` or `group` ignores its tag target: it always renders `h{level}`,
 * `ul` or `ol`, or the group node's own element.
 */
export const DEFAULT_ELEMENTS: Readonly<Record<ElementKind, ElementTarget>> = Object.freeze(
	Object.fromEntries(Object.entries(DEFAULT_TAGS).map(([kind, tag]) => [kind, Object.freeze({ tag })])) as Record<
		ElementKind,
		ElementTarget
	>
);

/** Kinds whose tag target is ignored. */
const FIXED: ReadonlySet<ElementKind> = new Set(['heading', 'list', 'group']);
/** Kinds that hold blocks or a whole paragraph, so any group element may stand in for their default tag. */
const BLOCK_KINDS: ReadonlySet<ElementKind> = new Set(['body', 'lead', 'paragraph', 'quote', 'codeBlock']);

/**
 * The tags a `{ tag }` target for `kind` may use, or `null` when its tag target is ignored. Block kinds may use
 * their default tag or any group element; the rest (inline kinds, list items, rules, images) only their default.
 */
export function allowedTags(kind: ElementKind): ReadonlySet<string> | null {
	if (FIXED.has(kind)) return null;
	const own = DEFAULT_TAGS[kind];
	return BLOCK_KINDS.has(kind) ? new Set([own, ...GROUP_ELEMENTS]) : new Set([own]);
}
