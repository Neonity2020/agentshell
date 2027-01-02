# Contributing to AgentShell

Thank you for your interest in contributing to AgentShell! This guide covers local setup, development scripts, checks, tests, and the pull request workflow.

## Prerequisites

- **Bun** `>= 1.5`
- Optional: `git`, `ripgrep`

Clone the repository and install dependencies:

```bash
git clone https://github.com/Neonity2020/agentshell.git
cd agentshell
bun install
```

## Development Scripts

- `bun run dev` — Start the API server and web UI together for local development
- `bun run dev:api` — Start the local Bun API server only
- `bun run dev:web` — Start the web UI dev server only
- `bun run build` — Build the project (also generates `routeTree.gen.ts` required by typecheck)
- `bun run desktop` — Launch the desktop app
- `bun run cli` — Run the AgentShell CLI

## Checks & Tests

Run these checks before opening a pull request:

- `bun run lint` — Lint and check formatting with Biome
- `bun run format` — Auto-format code with Biome
- `bun run build` — Build the app and generate `routeTree.gen.ts` for typecheck
- `bun run typecheck` — Run TypeScript type checking (`tsc --noEmit`)
- `bun test` — Run the test suite (`tests/` contains `agent/`, `lib/`, `server/`, and `ui/` using a temporary `AGENTSHELL_HOME` and offline scripted providers)

Optional checks:

- `bun run coverage` — Run tests with coverage reporting
- `bun run eval` — Run evaluation suites
- `bun run smoke` — Run smoke tests
- `bun run smoke:desktop` — Run desktop smoke tests

## Branch & PR Workflow

1. Create a feature or fix branch from `main`.
2. Keep changes focused and well-scoped.
3. Write clear, descriptive commit messages.
4. Update relevant tests and documentation. If you make protocol changes, keep `src/shared/protocol.ts` and `Spec.md` in sync.
5. Open a pull request against `main` and ensure `.github/workflows/ci.yml` passes across `ubuntu-latest`, `macos-26-intel`, and `windows-latest`.

## License

By contributing to AgentShell, you agree that your contributions will be licensed under the MIT License.
