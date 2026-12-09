// Unit tests for the shared core (src/api, src/config, src/utils, ...).
// Worker tests (*.spec.ts) run in workerd through vitest: `yarn cf:test`.
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  testMatch: ['**/*.test.ts'],
  testPathIgnorePatterns: ['/node_modules/'],
  collectCoverageFrom: ['src/**/*.ts', '!src/**/*.test.ts', '!src/**/*.spec.ts'],
};
