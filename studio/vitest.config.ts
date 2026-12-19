import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['tests/{driver,frontend}/**/*.test.{ts,tsx}'] } });
