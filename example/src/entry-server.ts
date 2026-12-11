/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { render as renderPage } from 'svelte/server';
import Page, { metadata } from './page.md';

/** Renders the Markdown page to HTML on the server, with its frontmatter metadata. */
export function render(): { html: string; metadata: unknown } {
	return { html: renderPage(Page).body, metadata };
}
