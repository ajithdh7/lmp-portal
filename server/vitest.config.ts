import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://lmp:lmp@localhost:5432/lmp_test',
      STORAGE_DIR: './.test-storage',
      ADMIN_EMAIL: 'admin@test.local',
      ADMIN_PASSWORD: 'AdminPass123',
    },
    fileParallelism: false,
    testTimeout: 20000,
  },
});
