# Security Policy

## Supported Versions

This project is under active development. Security fixes are applied to the latest version on `main`.

## Reporting a Vulnerability

**Please do not open a public GitHub issue for security vulnerabilities.**

To report a vulnerability, email the maintainers at the address listed in the repository profile, or use GitHub's [private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing/privately-reporting-a-security-vulnerability) feature.

Please include:
- A description of the vulnerability and its potential impact.
- Steps to reproduce or a proof-of-concept (if safe to share).
- Any suggested mitigations.

We will acknowledge your report within 5 business days and aim to provide a fix or mitigation plan within 30 days.

## Security Design Notes

- **Authentication:** All API endpoints are protected by Entra ID Bearer token validation (`auth.py`). `SKIP_AUTH=true` is for local development only and must never be set in production.
- **No client secrets in the browser extension:** The frontend uses PKCE for the OAuth flow — no client secret is embedded.
- **Entra ID tokens stay server-side:** The MCP OAuth flow exchanges Entra ID tokens server-side. Only an opaque MCP bearer token is returned to Copilot Studio.
- **Managed identity for Azure services:** The deployed Function App uses managed identity to access Cosmos DB, Azure OpenAI, Key Vault, and Storage — no credentials stored in app settings.
- **Redis with TLS only:** The Redis instance is configured with `tls_port` only and `enable_non_ssl_port = false`.
- **Key-based auth disabled on storage:** The storage account uses Entra ID (Azure AD) for all data-plane operations.
