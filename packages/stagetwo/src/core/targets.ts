// The platforms StageTwo writes pipelines for. The id is what --to takes on the command line.

import { azure } from './azure.ts'
import { github } from './github.ts'
import { gitlab } from './gitlab.ts'
import type { Note, Pipeline } from './model.ts'

export type TargetId = 'github' | 'azure-devops' | 'gitlab'

export type Target = {
  id: TargetId
  name: string
  /** where the pipeline files go, relative to the repository */
  writes: string
  /** false for a target that is listed before its writer is there: convert refuses it */
  ready: boolean
}

/** A file a writer makes, and the source pipelines it holds. */
export type File = { path: string; text: string; pipelines: string[] }

/**
 * A writer gets all the pipelines at once (GitLab puts several in one project file) and may add
 * notes of its own: what to set up on that platform.
 */
/** The runner the project chose for a label on this platform (stagetwo.toml [runners]), if any. */
export type RunnerFor = (label: string) => string | undefined

/** Where the project says a shared library lives on this platform (stagetwo.toml [libraries]), if it does. */
export type LibraryAt = (library: string) => string | undefined

/** notes: `all` are the pipelines of the same repository, which a pipeline may download from or start after. */
export type Writer = { files(ps: Pipeline[], runner?: RunnerFor, at?: LibraryAt): File[]; notes?(p: Pipeline, all: Pipeline[]): Note[] }

export const TARGETS: Target[] = [
  { id: 'github', name: 'GitHub Actions', writes: '.github/workflows/<pipeline>.yml', ready: true },
  { id: 'azure-devops', name: 'Azure DevOps Pipelines', writes: '.azure-pipelines/<pipeline>.yml', ready: true },
  { id: 'gitlab', name: 'GitLab CI/CD', writes: '.gitlab-ci.yml (with several: .gitlab/ci/<pipeline>.yml)', ready: true },
]

export const WRITERS: Record<TargetId, Writer> = { github, 'azure-devops': azure, gitlab }

export function targetById(id: string): Target | undefined {
  return TARGETS.find((t) => t.id === id)
}
