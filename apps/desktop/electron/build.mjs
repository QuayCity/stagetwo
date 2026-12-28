// Bundles the main process (with the core from packages/stagetwo) and the preload script into
// dist-electron/.

import { build } from 'esbuild'

const common = { bundle: true, platform: 'node', target: 'node24', sourcemap: true, logLevel: 'warning' }

await build({ ...common, entryPoints: ['electron/main.ts'], outfile: 'dist-electron/main.mjs', format: 'esm', external: ['electron'] })
await build({ ...common, entryPoints: ['electron/preload.ts'], outfile: 'dist-electron/preload.cjs', format: 'cjs', external: ['electron'] })
