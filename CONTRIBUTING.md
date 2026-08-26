# Contributing to Article Briefing

Thank you for your interest in contributing.

## Reporting issues

Search existing issues before opening a new one. Include reproduction steps,
expected and actual behavior, browser and OS versions, and relevant error messages.

## Submitting pull requests

1. Fork the repository and create a focused branch.
2. Follow the local development setup in the README.
3. Keep changes focused and do not commit credentials.
4. Run `npm run build` from `frontend/`.
5. Open a pull request with a clear description of the change and its motivation.

## Project structure

| Path | Description |
| --- | --- |
| `frontend/` | Edge extension built with React, TypeScript, and Webpack |
| `frontend/src/dataverse/` | Runtime organization configuration and Dataverse Web API client |

## Development environment

- Node.js 18 or newer
- Microsoft Edge
- A Dataverse development environment
- An Entra ID public client app with delegated Dynamics CRM access

## Secrets and credentials

Never commit secrets. The extension stores its non-secret tenant ID, client ID, and
service endpoints in browser-local settings. It uses PKCE and must not contain a
client secret.
