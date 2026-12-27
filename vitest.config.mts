// Vitest config for the Cloudflare Worker (runs tests inside workerd via
// Miniflare). Jest runs the shared-core unit tests (*.test.ts); Worker tests
// use *.spec.ts so the two runners never pick up each other's files.
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig, type Plugin } from 'vitest/config';

// Mirrors the wrangler [[rules]] Text rule: import *.yml as a string
const yamlAsText: Plugin = {
  name: 'yaml-as-text',
  transform(code, id) {
    if (id.endsWith('.yml')) {
      return { code: `export default ${JSON.stringify(code)};`, map: null };
    }
  }
};

export default defineConfig({
  plugins: [
    yamlAsText,
    cloudflareTest({
      wrangler: { configPath: './wrangler.toml' },
      miniflare: {
        bindings: {
          VC_API_KEY: 'test-key',
          WSDOT_ACCESS_CODE: 'test-wsdot-code',
          // Turnstile's always-pass test secret; siteverify is mocked anyway
          TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
          SESSION_SIGNING_KEY: 'test-signing-key',
          // Google sign-in (accounts.spec.ts signs its own ID tokens)
          GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com',
          ADMIN_EMAILS: 'Admin@Example.com, second-admin@example.com'
        }
      }
    })
  ],
  test: {
    include: ['src/worker/**/*.spec.ts'],
    // `yarn cf:test:coverage`. Istanbul is the only provider that works in
    // workerd. Floor at the current coverage, rounded down.
    coverage: {
      provider: 'istanbul',
      include: ['src/worker/**'],
      exclude: ['**/*.spec.ts'],
      thresholds: { statements: 90, branches: 77, functions: 94, lines: 90 }
    }
  }
});
