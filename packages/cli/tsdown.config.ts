import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/cli.ts', 'src/index.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  dts: true,
  clean: true,
  sourcemap: true,
  deps: {
    // The published package has no dependencies, so everything it uses is inside.
    onlyImport: [],
    // Add a package here together with its notice in THIRD_PARTY_NOTICES.md.
    onlyBundle: [
      '@orama/orama',
      '@t3-oss/env-core',
      'entities',
      'github-slugger',
      'linkify-it',
      'markdown-it',
      'mdurl',
      'punycode.js',
      'uc.micro',
      'zod',
    ],
  },
});
