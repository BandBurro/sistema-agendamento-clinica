import "@testing-library/jest-dom";

// Database tests only ever run against a database named for the purpose
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
