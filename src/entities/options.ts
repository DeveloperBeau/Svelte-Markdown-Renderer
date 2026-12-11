/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Frontmatter fields in source order: each key maps to its raw string value and the 1-based line it sits on. */
export type FrontmatterFields = ReadonlyMap<string, { value: string; line: number }>;

/** Turns the parsed frontmatter into the caller's own typed data, throwing `MarkdownError` when it is invalid. */
export type FrontmatterValidator<T> = (fields: FrontmatterFields, file: string) => T;
