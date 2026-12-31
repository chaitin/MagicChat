import { build } from 'esbuild'

// Browser workers load the published SDK as native ES modules, without an
// application's import map. Keep Markdown validation self-contained there.
await build({
  entryPoints: ['typescript/ui-message.ts'],
  outfile: 'dist/typescript/ui-message.js',
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  mainFields: ['module', 'main'],
  target: 'es2022',
  sourcemap: true,
  sourcesContent: true,
  legalComments: 'eof',
})
