# Security Policy

## Supported Versions

This project is under active development. Security fixes are applied to the latest
version on `main`.

## Reporting a Vulnerability

Do not open a public GitHub issue for security vulnerabilities. Email the maintainers
at the address listed in the repository profile or use GitHub private vulnerability
reporting.

Include a description and potential impact, safe reproduction steps, and any
suggested mitigations. We will acknowledge reports within five business days and aim
to provide a fix or mitigation plan within 30 days.

## Security Design Notes

- **Authentication:** The extension uses the OAuth 2.0 authorization code flow with
  PKCE and requests delegated Dataverse access for the organization entered by the
  user.
- **No browser client secrets:** The Entra app registration is a public client. Never
  add a client secret to the extension or its environment files.
- **Token storage:** Access, refresh, and ID tokens are stored in
  `chrome.storage.local`. Do not log or transmit them outside the Entra and Dataverse
  endpoints required by the application.
- **Endpoint validation:** Runtime organization URLs must use HTTPS and a
  `dynamics.com` host. Inference URLs must use HTTPS and a Power Platform
  `environment.api.powerplatform.com` host.
- **Audience separation:** The extension obtains separate access tokens for
  Dataverse and Power Automate. A token is only sent to its intended service.
- **Authorization:** Dataverse security roles and record ownership remain the source
  of truth for data access.
