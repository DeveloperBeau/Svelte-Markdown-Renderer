/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { MarkdownError } from '../src/entities/MarkdownError.js';
import { parseMarkdown } from '../src/domain/parse.js';
import { blockText, validDocument, withInjection } from './fuzz/generate.js';
import { INJECTIONS, type Injection } from './fuzz/injections.js';
import { fuzzIterations, fuzzSeeds, pick, prng, runSeeded, type Random } from './fuzz/prng.js';
import { between } from './fuzz/rng.js';

function expectRejected(next: Random, entry: Injection): void {
	const { source, line, column } = withInjection(next, entry);
	const firstLine = between(next, 1, 30);
	let error: unknown = null;
	try {
		parseMarkdown(source, 'f.md', firstLine);
	} catch (caught) {
		error = caught;
	}
	expect(error, entry.name).toBeInstanceOf(MarkdownError);
	const { file, line: got, column: gotColumn } = error as MarkdownError;
	expect([file, got, gotColumn], entry.name).toEqual(['f.md', line + firstLine - 1, column]);
}

describe('parse fuzz: valid documents parse to their model', () => {
	for (const seed of fuzzSeeds()) {
		it(`seed ${seed}`, () => {
			runSeeded(seed, fuzzIterations(), (next) => {
				const { source, model } = validDocument(next);
				const { blocks } = parseMarkdown(source, 'f.md', between(next, 1, 30));
				expect(blocks.map((block) => block.kind)).toEqual(model.blocks.map((block) => block.kind));
				expect(blocks.map(blockText)).toEqual(model.text);
			});
		});
	}
});

describe('parse fuzz: an injected construct throws at its position', () => {
	for (const seed of fuzzSeeds()) {
		it(`seed ${seed}`, () => {
			runSeeded(seed, fuzzIterations(), (next) => expectRejected(next, pick(next, INJECTIONS)));
		});
	}

	it.each(INJECTIONS.map((entry) => [entry.name, entry] as const))('%s, in every seed', (_, entry) => {
		for (const seed of fuzzSeeds()) expectRejected(prng(seed), entry);
	});
});
