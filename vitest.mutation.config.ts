import { defineConfig } from 'vitest/config';

process.env.FUZZ_FIXED_ONLY = '1';

export default defineConfig({
	test: {
		passWithNoTests: true,
		include: ['test/**/*.test.ts'],
		exclude: [
			'**/node_modules/**',
			'**/*.fuzz.render.test.ts',
			'**/*.integration.test.ts',
			'**/*.perf.test.ts'
		]
	}
});
