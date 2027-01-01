import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['dist/**', 'node_modules/**'],
    // Shared test machines can pause for several seconds.
    testTimeout: 20_000,
  },
});
