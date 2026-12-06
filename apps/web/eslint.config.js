import { createConfig } from '@flagora/eslint-config';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  ...createConfig({ tsconfigRootDir: import.meta.dirname, browser: true }),
  reactHooks.configs.flat.recommended,
  { ignores: ['e2e/**', 'playwright.config.ts'] },
];
