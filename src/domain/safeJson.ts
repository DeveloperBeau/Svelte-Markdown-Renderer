/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MarkdownError } from '../entities/MarkdownError.js';

/** Keys that safeJson rejects in an object, since they reach or replace an object's prototype. */
export const FORBIDDEN_KEYS: readonly string[] = ['__proto__', 'constructor', 'prototype'];

function fail(file: string, message: string): never {
	throw new MarkdownError(file, 1, 1, message);
}

function describePath(path: string): string {
	return path === '' ? 'the top level' : `"${path}"`;
}

function causeText(cause: unknown): string {
	return cause instanceof Error ? cause.message : String(cause);
}

/** Reads one property, turning anything it throws (a Proxy trap, say) into an error that names the path. */
function readChild(parent: object, key: string, file: string, path: string): unknown {
	try {
		return (parent as Record<string, unknown>)[key];
	} catch (cause) {
		return fail(file, `Expected ${describePath(path)} to be readable, but reading it threw: ${causeText(cause)}`);
	}
}

/** Walks `value`, throwing at the first thing that would not survive a JSON round trip unchanged. */
function checkData(value: unknown, file: string, ancestors: Set<object>, path: string): void {
	try {
		checkNode(value, file, ancestors, path);
	} catch (cause) {
		if (cause instanceof MarkdownError) throw cause;
		fail(file, `Expected ${describePath(path)} to be inspectable, but inspecting it threw: ${causeText(cause)}`);
	}
}

function checkNode(value: unknown, file: string, ancestors: Set<object>, path: string): void {
	const where = describePath(path);
	if (typeof value === 'string' || typeof value === 'boolean') return;
	if (typeof value === 'number') {
		if (!Number.isFinite(value)) fail(file, `Expected a finite number at ${where}, but found NaN or Infinity.`);
		if (Object.is(value, -0)) fail(file, `Expected a number other than -0 at ${where}, which JSON turns into 0.`);
		return;
	}
	if (value === null) return;
	if (typeof value !== 'object') {
		fail(file, `Expected JSON data at ${where}, but found ${typeof value}, which does not survive a JSON round trip.`);
	}
	const proto: unknown = Object.getPrototypeOf(value);
	if (proto !== null && proto !== Object.prototype && proto !== Array.prototype) {
		fail(
			file,
			`Expected plain data (objects, arrays, strings, numbers, booleans, null) at ${where}, but found a class instance, Map, Set or Date.`
		);
	}
	if (ancestors.has(value)) fail(file, `Expected data without a cycle, but ${where} points back to one of its parents.`);
	if (Object.getOwnPropertySymbols(value).length > 0) fail(file, `Expected no symbol keys at ${where}, which JSON drops.`);
	const isArray = Array.isArray(value);
	const keys = Object.keys(value);
	if (Object.getOwnPropertyNames(value).length !== keys.length + (isArray ? 1 : 0)) {
		fail(file, `Expected only enumerable properties at ${where}, but a hidden one would be dropped.`);
	}
	for (const key of keys) {
		const descriptor = Object.getOwnPropertyDescriptor(value, key) as PropertyDescriptor;
		if (descriptor.get !== undefined || descriptor.set !== undefined) {
			const at = isArray ? `${path}[${key}]` : path === '' ? key : `${path}.${key}`;
			fail(file, `Expected a plain value at ${describePath(at)}, but it is a getter or setter, which can change between reads.`);
		}
	}
	ancestors.add(value);
	if (isArray) {
		if (keys.length !== value.length) fail(file, `Expected a dense array at ${where}, but it has holes or extra properties.`);
		for (let i = 0; i < value.length; i++) checkData(readChild(value, String(i), file, `${path}[${i}]`), file, ancestors, `${path}[${i}]`);
	} else {
		for (const key of keys) {
			const childPath = path === '' ? key : `${path}.${key}`;
			if (FORBIDDEN_KEYS.includes(key)) fail(file, `Expected a key other than "${key}" at ${where}, which is reserved.`);
			checkData(readChild(value, key, file, childPath), file, ancestors, childPath);
		}
	}
	ancestors.delete(value);
}

/** Serialises `value` to JSON that is safe to embed in a script tag, or throws when it is not plain JSON data. */
export function safeJson(value: unknown, file: string): string {
	checkData(value, file, new Set(), '');
	// One snapshot, and the original is never read again. A Proxy (which could answer differently on each read)
	// cannot be cloned, so it is rejected here, wherever it sits in the data.
	let snapshot: unknown;
	try {
		snapshot = structuredClone(value);
	} catch (cause) {
		fail(file, `Expected data that can be copied once, but copying it failed: ${causeText(cause)}`);
	}
	const json = JSON.stringify(snapshot);
	return json.replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
