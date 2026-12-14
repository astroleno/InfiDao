const nextJest = require("next/jest");

const createJestConfig = nextJest({
  dir: "./",
});

const customJestConfig = {
  // Keep concurrent jsdom suites within the same resource envelope as CI.
  maxWorkers: 2,
  roots: ["<rootDir>/tests"],
  setupFilesAfterEnv: ["<rootDir>/tests/setup/jest.setup.ts"],
  testEnvironment: "jest-environment-jsdom",
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/src/$1",
  },
  testPathIgnorePatterns: [
    "<rootDir>/.next/",
    "<rootDir>/node_modules/",
    "<rootDir>/ref/",
    "<rootDir>/tests/e2e/",
    "<rootDir>/web/",
  ],
  modulePathIgnorePatterns: ["<rootDir>/ref/", "<rootDir>/web/"],
};

module.exports = createJestConfig(customJestConfig);
