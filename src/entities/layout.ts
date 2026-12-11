/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Block, Pos } from './tree.js';

/**
 * A top-level node after layout: a block, a `group` that wraps nodes in one HTML element, or a `lead` paragraph.
 * A group carries its opening node's position and a lead its paragraph's position.
 */
export type LayoutNode =
	| Block
	| ({ kind: 'group'; element: string; children: LayoutNode[] } & Pos)
	| ({ kind: 'lead'; block: Block & { kind: 'paragraph' } } & Pos);

/** One layout step: takes the current top-level nodes and returns the reshaped nodes. */
export type LayoutRule = (nodes: readonly LayoutNode[]) => LayoutNode[];
