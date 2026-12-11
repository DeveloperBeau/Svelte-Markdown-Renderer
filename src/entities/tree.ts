/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A 1-based position in the source file. */
export type Pos = { line: number; column: number };

/** Inline content: text, emphasis, code spans, links and images. */
export type Inline =
	| { kind: 'text'; value: string }
	| { kind: 'strong' | 'em'; children: Inline[] }
	| { kind: 'code'; value: string }
	| ({ kind: 'link'; href: string; children: Inline[] } & Pos)
	| ({ kind: 'image'; src: string; alt: string } & Pos);

/** A component prop value, positioned at the value's first character. */
export type PropValue = (
	| { kind: 'string'; value: string }
	| { kind: 'number'; value: number }
	| { kind: 'boolean'; value: boolean }
	| { kind: 'identifier'; name: string }
) &
	Pos;

/** A block, positioned at its first character. */
export type Block = Pos &
	(
		| { kind: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; children: Inline[] }
		| { kind: 'paragraph'; children: Inline[] }
		| { kind: 'list'; ordered: boolean; items: Inline[][] }
		| { kind: 'quote'; children: Block[] }
		| { kind: 'codeBlock'; lang: string | null; value: string }
		| { kind: 'rule' }
		| { kind: 'component'; name: string; props: ReadonlyMap<string, PropValue>; children: Inline[] | null }
	);

/** One name bound by an import in the post's `<script>`. `imported` is `'*'` for a namespace import. */
export type ScriptImport = { local: string; imported: string | 'default'; from: string };

/** A parsed Markdown body. */
export type MarkdownDocument = {
	script: { source: string; lang: 'ts' | null; imports: ScriptImport[] } | null;
	style: string | null;
	blocks: Block[];
};
