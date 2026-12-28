import pkg from '../package.json' with { type: 'json' }

/** From package.json, the one place it is kept: scripts/set-version.mjs sets it. */
export const VERSION = pkg.version
