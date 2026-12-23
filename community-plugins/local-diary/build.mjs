import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const absWorkingDir = fileURLToPath(new URL('.', import.meta.url))

export async function buildDiary() {
  await Promise.all([
    build({
      absWorkingDir,
      entryPoints: ['index.ts'],
      outfile: 'lib/index.js',
      bundle: true,
      packages: 'external',
      platform: 'node',
      format: 'esm',
      target: 'node22.18',
      charset: 'utf8',
    }),
    build({
      absWorkingDir,
      entryPoints: ['client/client.ts'],
      outfile: 'dist/panel.js',
      bundle: true,
      alias: { react: './host-react.js' },
      platform: 'browser',
      format: 'iife',
      globalName: 'AuraPanel',
      footer: { js: 'return AuraPanel.default;' },
      jsx: 'transform',
      loader: { '.css': 'text' },
      target: 'es2022',
      charset: 'utf8',
    }),
  ])
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await buildDiary()
