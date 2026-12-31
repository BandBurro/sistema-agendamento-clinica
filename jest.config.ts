import type { Config } from "jest";
import nextJest from "next/jest.js";

const createJestConfig = nextJest({ dir: "./" });

const config: Config = {
  coverageProvider: "v8",
  testEnvironment: "jsdom",
  setupFilesAfterEnv: ["<rootDir>/jest.setup.ts"],
  // The database tests share one database
  maxWorkers: 1,
  moduleNameMapper: {
    // Jest runs CommonJS; Prisma ships the same files as .js
    "^(@prisma/client/runtime/.+)\\.mjs$": "$1.js",
    "^@/auth$": "<rootDir>/auth",
    "^@/(.*)$": "<rootDir>/src/$1",
  },
  collectCoverageFrom: [
    "src/**/*.{ts,tsx}",
    "!src/**/*.d.ts",
    "!src/generated/**",
  ],
};

export default createJestConfig(config);
