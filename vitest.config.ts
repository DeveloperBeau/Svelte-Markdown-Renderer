import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		passWithNoTests: true,
		coverage: {
			provider: 'v8',
			include: ['src/**'],
			thresholds: { statements: 100, lines: 100, branches: 95 }
		},
		projects: [
			{
				extends: true,
				test: {
					name: 'unit',
					include: ['test/**/*.test.ts'],
					exclude: ['**/*.integration.test.ts', '**/node_modules/**']
				}
			},
			{
				extends: true,
				test: {
					name: 'integration',
					include: ['test/**/*.integration.test.ts'],
					fileParallelism: false,
					globalSetup: ['test/setup/buildDist.ts'],
					// Type tests read dist/*.d.ts, which the global setup builds first.
					typecheck: { enabled: true, include: ['test/**/*.test-d.ts'], tsconfig: './tsconfig.json' }
				}
			}
		]
	}
});
