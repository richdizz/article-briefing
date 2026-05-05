# Contributing to Article Briefing

Thank you for your interest in contributing! This document outlines the process for reporting bugs, proposing features, and submitting pull requests.

## Code of Conduct

Please be respectful and constructive in all interactions. We follow the [Contributor Covenant](https://www.contributor-covenant.org/) code of conduct.

## Reporting Bugs

1. Search [existing issues](../../issues) to avoid duplicates.
2. Open a new issue with:
   - A clear title and description.
   - Steps to reproduce the bug.
   - Expected vs. actual behaviour.
   - Browser version, OS, and any relevant error messages or screenshots.

## Requesting Features

Open an issue tagged **enhancement** with a description of the use case and why it would benefit other users.

## Submitting Pull Requests

1. **Fork** the repo and create your branch from `main`:
   ```bash
   git checkout -b feat/my-feature
   ```

2. **Set up local development** — follow the [Local Development](README.md#local-development) section in the README.

3. **Make your changes**, keeping commits focused and descriptive.

4. **Test your changes:**
   - Backend: run `func start` and exercise the endpoints manually or via the extension.
   - Frontend: run `npm run dev` in `frontend/` and reload the extension in Edge.
   - Terraform changes: run `terraform validate && terraform plan` in `infra/`.

5. **Open a pull request** against `main` with a clear description of what and why.

## Project Structure

| Directory | Description |
|-----------|-------------|
| `backend/` | Azure Functions (Python) — article inference, cart CRUD, MCP server |
| `frontend/` | Edge extension (React + TypeScript + Webpack) |
| `infra/` | Terraform configuration for all Azure resources |
| `deploy.sh` | Helper script for full infrastructure + backend deployment |

## Development Environment

- Python 3.11+
- Node.js 18+
- Azure Functions Core Tools v4
- Terraform ≥ 1.7
- Azure CLI

See the README for detailed setup instructions.

## Secrets and Credentials

**Never commit secrets.** The following files are gitignored and must not be added to source control:
- `backend/local.settings.json` — copy from `backend/local.settings.json.example`
- `frontend/.env` — copy from `frontend/.env.example`
- `frontend/.env.production` — copy from `frontend/.env.production.example`
- `infra/terraform.tfvars`

If you accidentally commit a credential, treat it as compromised and rotate it immediately.
