# lint:meta rule catalog

Run `pnpm lint:meta --list-rules` for the machine-readable list from the registry.

## Adding a rule

1. Prefer a published factory from `@noctcore/lint-meta-rules`, or export a local `IMetaRule` object.
2. Register it in `tools/lint-meta/registry.ts`.
3. Run `pnpm generate:lint-meta-docs` to refresh this file.

## Rules

| Rule ID                                      | Category    | CI-critical | What it guards                                                                                                                                                                                 |
| -------------------------------------------- | ----------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `eslint-config-no-warn`                      | config      | **yes**     | Every rule in the RESOLVED ESLint config is "error" or "off", never "warn", including severities a spread preset injects.                                                                      |
| `eslint-override-paths-exist`                | config      | **yes**     | Paths written in an ESLint flat config `files` or `ignores` entry (and the directory a `files` glob starts in) must exist, so a moved folder cannot leave an override that applies to nothing. |
| `no-inline-lint-disable`                     | source-text | **yes**     | Hand-written source must not carry inline eslint-disable directives; a deliberate exception belongs in a scoped config override.                                                               |
| `no-ts-ignore`                               | source-text | **yes**     | Hand-written source must not suppress TypeScript errors with @ts-ignore (or @ts-expect-error unless allowed).                                                                                  |
| `github-actions-least-privilege-permissions` | ci          | **yes**     | GitHub Actions workflows declare a read-only top-level `permissions:` (no `write-all`/`read-all`, no `<scope>: write`); writes go on the job that needs them.                                  |
| `github-actions-timeout-required`            | ci          | **yes**     | GitHub Actions jobs must declare a job-level timeout-minutes (reusable-workflow calls are exempt).                                                                                             |
