// Unit tests for the shared core (src/api, src/config, src/utils, ...).
// Worker tests (*.spec.ts) run in workerd through vitest: `yarn cf:test`.
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  testMatch: ['**/*.test.ts'],
  testPathIgnorePatterns: ['/node_modules/'],
  // src/worker is covered by Vitest (vitest.config.mts); interfaces are types.
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/worker/**',
    '!src/interfaces/**',
    '!src/**/*.test.ts',
    '!src/**/*.spec.ts',
  ],
  // Floor at the current coverage, rounded down. Raise it as tests are added.
  coverageThreshold: {
    global: { statements: 70, branches: 65, functions: 69, lines: 71 },
  },
};
