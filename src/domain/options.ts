/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ElementKind } from '../entities/elements.js';
import { MarkdownError } from '../entities/MarkdownError.js';
import type { MarkdownOptions } from '../entities/options.js';
import { COMPONENT, PROP } from './component.js';
import { allowedTags, DEFAULT_ELEMENTS } from './elements.js';
import { checkOptions } from './parse.js';
import { allowedSpecifier } from './script.js';

/** Words a strict-mode module can not use as a binding, which an `export` option is never allowed to be. */
export const RESERVED_WORDS: ReadonlySet<string> = new Set([
	'await',
	'break',
	'case',
	'catch',
	'class',
	'const',
	'continue',
	'debugger',
	'default',
	'delete',
	'do',
	'else',
	'enum',
	'export',
	'extends',
	'false',
	'finally',
	'for',
	'function',
	'if',
	'implements',
	'import',
	'in',
	'instanceof',
	'interface',
	'let',
	'new',
	'null',
	'package',
	'private',
	'protected',
	'public',
	'return',
	'static',
	'super',
	'switch',
	'this',
	'throw',
	'true',
	'try',
	'typeof',
	'var',
	'void',
	'while',
	'with',
	'yield',
	'arguments',
	'eval'
]);

const KEYS = [
	'include',
	'exclude',
	'elements',
	'components',
	'layout',
	'frontmatter',
	'headingLevels',
	'allowedSchemes',
	'urlProps'
];
/** The keys an element target may have: a tag target, or an import target. */
const TAG_KEYS = ['tag'];
const IMPORT_KEYS = ['from', 'export'];
const SCHEME = /^[a-z][a-z0-9+.-]*$/;
/** Schemes that run code or read local data, which `allowedSchemes` may never allow, in any case. */
const UNSAFE_SCHEMES: ReadonlySet<string> = new Set(['javascript', 'vbscript', 'data', 'file', 'blob']);

/** An object read as plain key-value data. */
type Entries = Record<string, unknown>;

function fail(message: string): never {
	throw new MarkdownError('<options>', 1, 1, message);
}

/** A short, safe description of a value for an error message. */
function describe(value: unknown): string {
	if (value === null) return 'null';
	if (Array.isArray(value)) return 'an array';
	if (typeof value === 'string') return JSON.stringify(value);
	if (typeof value === 'function') return 'a function';
	if (typeof value === 'object') return 'an object';
	return String(value);
}

function isObject(value: unknown): value is Entries {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPattern(value: unknown): boolean {
	return typeof value === 'string' || value instanceof RegExp;
}

function isFilter(value: unknown): boolean {
	return isPattern(value) || (Array.isArray(value) && value.every(isPattern));
}

function isList(value: unknown, test: (entry: unknown) => boolean): boolean {
	return Array.isArray(value) && value.every(test);
}

/** Checks the `from` and optional `export` of an import target, naming it `where` in the message. */
function checkImport(where: string, target: Entries): void {
	const { from } = target;
	if (typeof from !== 'string' || !allowedSpecifier(from)) {
		fail(`Expected ${where}.from to be a relative, alias or package import, but found ${describe(from)}.`);
	}
	const name = target.export;
	if (name !== undefined && (typeof name !== 'string' || !PROP.test(name) || RESERVED_WORDS.has(name))) {
		fail(`Expected ${where}.export to be an identifier matching ${PROP} that is not a reserved word, but found ${describe(name)}.`);
	}
}

function checkElements(elements: unknown): void {
	if (!isObject(elements)) fail(`Expected elements to be an object, but found ${describe(elements)}.`);
	for (const [kind, target] of Object.entries(elements)) {
		if (!Object.hasOwn(DEFAULT_ELEMENTS, kind)) {
			fail(`Expected an element kind from ${Object.keys(DEFAULT_ELEMENTS).join(', ')}, but found ${JSON.stringify(kind)}.`);
		}
		const where = `elements.${kind}`;
		if (!isObject(target) || ('tag' in target) === ('from' in target)) {
			fail(`Expected ${where} to be { tag } or { from, export? }, but found ${describe(target)}.`);
		}
		const keys = 'tag' in target ? TAG_KEYS : IMPORT_KEYS;
		const extra = Object.keys(target).find((key) => !keys.includes(key));
		if (extra !== undefined) fail(`Expected ${where} to have only the keys ${keys.join(', ')}, but found ${JSON.stringify(extra)}.`);
		if ('tag' in target) {
			const { tag } = target;
			if (typeof tag !== 'string') fail(`Expected ${where}.tag to be a string, but found ${describe(tag)}.`);
			const tags = allowedTags(kind as ElementKind);
			if (tags !== null && !tags.has(tag)) {
				fail(`Expected the tag for ${kind} to be one of ${[...tags].join(', ')}, but found ${JSON.stringify(tag)}.`);
			}
		} else {
			checkImport(where, target);
		}
	}
}

function checkComponents(components: unknown): void {
	if (!isObject(components)) fail(`Expected components to be an object, but found ${describe(components)}.`);
	for (const [name, entry] of Object.entries(components)) {
		if (!COMPONENT.test(name)) fail(`Expected a components name matching ${COMPONENT}, but found ${JSON.stringify(name)}.`);
		if (!isObject(entry)) fail(`Expected components.${name} to be { from, export? }, but found ${describe(entry)}.`);
		checkImport(`components.${name}`, entry);
	}
}

function checkSchemes(schemes: unknown): void {
	if (!isObject(schemes)) fail(`Expected allowedSchemes to be { link?, image? }, but found ${describe(schemes)}.`);
	for (const key of ['link', 'image']) {
		const list = schemes[key];
		const unsafe = Array.isArray(list) ? list.find((entry) => typeof entry === 'string' && UNSAFE_SCHEMES.has(entry.toLowerCase())) : undefined;
		if (unsafe !== undefined) {
			fail(`Expected allowedSchemes.${key} to leave out javascript, vbscript, data, file and blob, but found ${JSON.stringify(unsafe)}.`);
		}
		if (list !== undefined && !isList(list, (entry) => typeof entry === 'string' && SCHEME.test(entry))) {
			fail(`Expected allowedSchemes.${key} to be a list of lowercase schemes without ":", but found ${describe(list)}.`);
		}
	}
}

/**
 * Throws a `MarkdownError` for the file `"<options>"` at the first invalid option: an unknown key, element kind or target key,
 * a tag a kind may not use, a `from` that post imports could not use, a bad components name or export name, heading
 * levels outside 1 to 6, or a value of the wrong type.
 */
export function validateOptions<T>(options: MarkdownOptions<T>): void {
	const given: unknown = options;
	if (!isObject(given)) fail(`Expected the options to be an object, but found ${describe(given)}.`);
	const unknown = Object.keys(given).find((key) => !KEYS.includes(key));
	if (unknown !== undefined) fail(`Expected only known options (${KEYS.join(', ')}), but found ${JSON.stringify(unknown)}.`);
	const { include, exclude, elements, components, layout, frontmatter, headingLevels, allowedSchemes, urlProps } = given;
	// An empty list would make Vite's createFilter match every file, so it is refused.
	const empty = Array.isArray(include) && include.length === 0;
	if ((!isFilter(include) && typeof include !== 'function') || empty) {
		fail(`Expected include to be a glob, a RegExp, a non-empty list of them or a function, but found ${describe(include)}.`);
	}
	if (exclude !== undefined && !isFilter(exclude)) {
		fail(`Expected exclude to be a glob, a RegExp or a list of them, but found ${describe(exclude)}.`);
	}
	if (elements !== undefined) checkElements(elements);
	if (components !== undefined) checkComponents(components);
	if (layout !== undefined && !isList(layout, (rule) => typeof rule === 'function')) {
		fail(`Expected layout to be a list of rule functions, but found ${describe(layout)}.`);
	}
	if (frontmatter !== undefined && typeof frontmatter !== 'function') {
		fail(`Expected frontmatter to be a validator function, but found ${describe(frontmatter)}.`);
	}
	if (headingLevels !== undefined) {
		if (!isObject(headingLevels)) fail(`Expected headingLevels to be { min, max }, but found ${describe(headingLevels)}.`);
		checkOptions({ headingLevels: headingLevels as { min: number; max: number } });
	}
	if (allowedSchemes !== undefined) checkSchemes(allowedSchemes);
	if (urlProps !== undefined && !isList(urlProps, (name) => typeof name === 'string' && PROP.test(name))) {
		fail(`Expected urlProps to be a list of prop names matching ${PROP}, but found ${describe(urlProps)}.`);
	}
}
