# Security Policy

## Supported Versions

Security fixes are provided for the latest released version (currently `v1.27.x`) and the `main` branch.

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, use **GitHub Private Vulnerability Reporting** (`Security` tab -> `Report a vulnerability` / Security Advisories) to report issues privately.

To help us investigate and respond quickly, please include:

- AgentShell version (or commit SHA)
- Operating system and architecture
- Bun version
- Minimal reproduction steps or a proof of concept
- Potential impact and suggested mitigation (if known)

## Security Model & Local Execution

AgentShell is a **local-first** coding agent workbench. It includes:

- Local `bash` tool execution
- Local file read, write, and edit tools
- A local Bun backend server

All operations execute within the permissions of your local user account. Please take the following precautions:

- Keep `$AGENTSHELL_HOME` (default: `~/.agentshell`, `0700` permissions) properly restricted to your user.
- Protect credential files such as `auth.json` and avoid committing or sharing them.
- Avoid exposing the local server to untrusted networks without proper access controls.
- Exercise caution when approving high-risk commands or running AgentShell against untrusted repositories.

## Scope

Examples of security vulnerabilities in scope:

- Sandbox or permission-boundary bypasses
- Credential or secret leakage
- Unauthorized local API access
- Prototype pollution or command injection in AgentShell itself

Out of scope (intended behavior):

- Local commands, file edits, or tool actions that the user explicitly authorizes the agent to execute under their local permissions
