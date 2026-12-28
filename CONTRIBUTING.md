# Contributing to StageTwo

Thanks for helping. Bug reports, fixes, new pipeline sources and targets, docs: all welcome.

## Before you start

- **Open an issue first** for anything bigger than a small fix, so we can agree on the approach
  before you spend time on it.
- **Write it yourself.** StageTwo is a clean-room project. Do not copy code, text, icons or
  screenshots from GitHub Actions Importer, Jenkins plugins, TeamCity or any other tool whose
  licence does not allow it, and do not decompile them. Reading public documentation to understand
  behaviour is fine.
- **Pipelines from real projects** make the best test cases, but strip names, hosts and secrets
  before you add one under `packages/stagetwo/test/fixtures/`.
- By sending a pull request you agree it is published under the [MIT licence](LICENSE).

## Setting up

You need Node 24.

```sh
cd packages/stagetwo && npm install
```

Node 24 runs the TypeScript directly; there is no build step for the core or the CLI:

```sh
node packages/stagetwo/src/cli/main.ts --help
```

## Running the tests

| what | where | command |
| --- | --- | --- |
| type check | `packages/stagetwo` | `npm run typecheck` |
| core unit tests | `packages/stagetwo` | `npm test` |
| the CLI contract | `packages/stagetwo` | `npm run test:cli` |
| the single-file CLI | `packages/stagetwo` | `npm run build:cli`, then `STAGETWO_CLI=$PWD/build/stagetwo.exe npm run test:cli` (an absolute path: the tests run in other folders) |
| the screenshots in docs/images | `e2e` | `npm run screenshots` (after changing a screen; look at them before you commit) |
| against a real Jenkins | `testbed`, then `packages/stagetwo` | `./up.sh jenkins`, then `STAGETWO_TESTBED=1 npm run test:cli` (see [testbed/README.md](testbed/README.md)) |

## Pull requests

- One change per pull request, with a test that fails without it.
- `npm run typecheck` and the tests above pass.
- Match the code around it. Comments explain why, not what.
- Text users see is plain and short: say what happened and what to do next.

## Releasing (maintainers)

1. Write a `## <version>` section on top of `CHANGELOG.md`, for the people who use StageTwo.
2. `node packages/stagetwo/scripts/set-version.mjs <version>`, in a pull request.
3. Once it is merged and green, push the tag `v<version>`: the Release workflow builds everything
   and publishes it with the notes. Run that workflow by hand for a dry run that publishes nothing.
