/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MarkdownError } from '../entities/MarkdownError.js';

const FORBIDDEN_KEYS = ['__proto__', 'constructor', 'prototype'];

function fail(file: string, message: string): never {
	throw new MarkdownError(file, 1, 1, message);
}

function checkData(value: unknown, file: string, ancestors: Set<object>): void {
	if (typeof value === 'string' || typeof value === 'boolean') return;
	if (typeof value === 'number') {
		if (!Number.isFinite(value)) fail(file, 'Expected a finite number, but found NaN or Infinity.');
		return;
	}
	if (value === null) return;
	if (typeof value !== 'object') {
		fail(file, `Expected JSON data, but found ${typeof value}, which does not survive a JSON round trip.`);
	}
	const proto: unknown = Object.getPrototypeOf(value);
	if (proto !== null && proto !== Object.prototype && proto !== Array.prototype) {
		fail(file, 'Expected plain data (objects, arrays, strings, numbers, booleans, null), but found a class instance, Map, Set or Date.');
	}
	if (ancestors.has(value)) fail(file, 'Expected data without a cycle, but an object contains itself.');
	ancestors.add(value);
	if (Array.isArray(value)) {
		for (let i = 0; i < value.length; i++) checkData(value[i], file, ancestors);
	} else {
		for (const key of Object.getOwnPropertyNames(value)) {
			if (FORBIDDEN_KEYS.includes(key)) fail(file, `Expected a key other than "${key}", which is reserved.`);
			checkData((value as Record<string, unknown>)[key], file, ancestors);
		}
	}
	ancestors.delete(value);
}

/** Serialises `value` to JSON that is safe to embed in a script tag, or throws when it is not plain JSON data. */
export function safeJson(value: unknown, file: string): string {
	checkData(value, file, new Set());
	const json = JSON.stringify(value);
	return json.replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
