import { defineConfig } from 'vitest/config'

import baseConfig from './vitest.config'

/** Network-heavy parity check against the Python pipeline; see tests/parity. */
export default defineConfig({
  ...baseConfig,
  test: {
    ...baseConfig.test,
    include: ['tests/parity/**/*.parity.ts'],
    environment: 'node',
  },
})
