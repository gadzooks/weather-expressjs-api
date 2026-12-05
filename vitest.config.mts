// Vitest config for the Cloudflare Worker (runs tests inside workerd via
// Miniflare). Jest still runs the Node/Lambda tests (*.test.ts); Worker tests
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
      miniflare: { bindings: { VC_API_KEY: 'test-key' } }
    })
  ],
  test: {
    include: ['src/worker/**/*.spec.ts']
  }
});
