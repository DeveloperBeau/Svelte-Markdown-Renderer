import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		passWithNoTests: true,
		env: { FUZZ_FIXED_ONLY: '1' },
		include: ['test/**/*.test.ts'],
		exclude: [
			'**/node_modules/**',
			'**/*.fuzz.render.test.ts',
			'**/*.integration.test.ts',
			'**/*.test-d.ts',
			'**/*.perf.test.ts'
		]
	}
});
