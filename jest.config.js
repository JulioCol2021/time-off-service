/** Unit test configuration (co-located *.spec.ts files under src). */
module.exports = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: 'src',
  testRegex: '.*\\.spec\\.ts$',
  transform: {
    '^.+\\.(t|j)s$': 'ts-jest',
  },
  // Unit coverage targets the business logic. The HTTP layer (controllers,
  // filters, views) is exercised end-to-end in test/*.e2e-spec.ts.
  collectCoverageFrom: [
    'balances/balances.service.ts',
    'time-off/time-off.service.ts',
    'sync/sync.service.ts',
    'hcm/http-hcm-client.service.ts',
    'common/dates.ts',
    'common/retry.ts',
  ],
  coverageDirectory: '../coverage',
  testEnvironment: 'node',
  coverageThreshold: {
    global: {
      branches: 75,
      functions: 85,
      lines: 85,
      statements: 85,
    },
  },
};
