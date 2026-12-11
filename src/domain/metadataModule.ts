/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MarkdownError } from '../entities/MarkdownError.js';
import type { FrontmatterFields, FrontmatterValidator, MarkdownOptions } from '../entities/options.js';
import { isMarkdownError, shown } from './errors.js';
import { splitFrontmatter } from './frontmatter.js';
import { validateOptions } from './options.js';
import { FORBIDDEN_KEYS, safeJson } from './safeJson.js';

/**
 * The metadata for parsed frontmatter `fields` (`null` when the file has none). Without a validator it is an
 * object of the raw strings in source order, and a reserved key throws at its line. With one, the validator gets
 * the fields (an empty Map when there are none) and the file, and its return value is the metadata; anything it
 * throws other than a `MarkdownError` becomes one at line 1, column 1 starting "frontmatter validator: ".
 */
export function frontmatterMetadata<T>(
	fields: FrontmatterFields | null,
	file: string,
	validator: FrontmatterValidator<T> | undefined
): unknown {
	const entries = fields ?? new Map<string, { value: string; line: number }>();
	if (validator === undefined) {
		const metadata: Record<string, string> = {};
		for (const [key, { value, line }] of entries) {
			if (FORBIDDEN_KEYS.includes(key)) {
				throw new MarkdownError(file, line, 1, `Expected a frontmatter key other than "${key}", which is reserved.`);
			}
			metadata[key] = value;
		}
		return metadata;
	}
	try {
		return validator(entries, file);
	} catch (error) {
		if (isMarkdownError(error)) throw error;
		throw new MarkdownError(file, 1, 1, `frontmatter validator: ${shown(error)}`);
	}
}

/**
 * The metadata module for a `.md` file: `export const metadata = <JSON>;`, built from the frontmatter alone (the
 * body is never parsed). Validates `options` first. Throws a `MarkdownError` on the first problem.
 */
export function metadataModule<T>(source: string, file: string, options: MarkdownOptions<T>): string {
	validateOptions(options);
	const { fields } = splitFrontmatter(source, file);
	return `export const metadata = ${safeJson(frontmatterMetadata(fields, file, options.frontmatter), file)};`;
}
