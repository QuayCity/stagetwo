import { defineConfig } from '@playwright/test'

// Two projects:
//   ui  - the built screens in a browser, answering from the core's sample data (src/fake.json)
//   app - the real Electron app and core, on a copy of the test repository
//         (app/real-app.spec.ts; needs a built apps/desktop)
//   docs - only when named (npm run screenshots): the screenshots in docs/images
// the workers read this file again without the command line: the environment tells them
if (process.argv.includes('--project=docs')) process.env.SCREENSHOTS = '1'

export default defineConfig({
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  projects: [
    { name: 'ui', testDir: './ui', use: { baseURL: 'http://localhost:4329', viewport: { width: 1280, height: 800 } } },
    { name: 'app', testDir: './app', timeout: 120_000, workers: 1 },
    ...(process.env.SCREENSHOTS ? [{ name: 'docs', testDir: './docs', use: { baseURL: 'http://localhost:4329', viewport: { width: 1280, height: 800 }, colorScheme: 'light' as const } }] : []),
  ],
  webServer: {
    command: 'cd ../apps/desktop && npm run build && npx vite preview --port 4329 --strictPort',
    url: 'http://localhost:4329',
    reuseExistingServer: true,
    timeout: 120_000,
  },
})
