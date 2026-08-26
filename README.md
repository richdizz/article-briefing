# Article Briefing

Article Briefing is a Microsoft Edge extension for collecting article metadata in
Dataverse article bundles. The extension reads the active page, authenticates users
with Microsoft Entra ID, and stores bundles and articles directly through the
Dataverse Web API.

## Architecture

- **Frontend:** React, TypeScript, and Webpack browser extension in `frontend/`.
- **Authentication:** OAuth 2.0 authorization code flow with PKCE through
  `chrome.identity.launchWebAuthFlow`.
- **Data:** Dataverse Web API v9.2.
- **Article inference:** An Entra-secured Power Automate HTTP trigger configured at
  runtime.

The former Azure Functions, Cosmos DB, Redis, Azure OpenAI, and Terraform solution is
not part of this branch.

## Dataverse schema

The extension expects these entity sets and columns:

| Entity set | Columns |
| --- | --- |
| `octo_articlebundles` | `octo_articlebundleid`, `octo_name`, `createdby`, `createdon`, `modifiedby`, `modifiedon` |
| `octo_articles` | `octo_articleid`, `octo_name`, `octo_author`, `octo_source`, `octo_publishdate`, `octo_body`, `octo_url`, `createdby`, `createdon`, `octo_sortorder`, `octo_articlebundle` |

`octo_articlebundle` must be a lookup from an article to its bundle. Configure
Dataverse security roles so signed-in users can read, create, update, and delete the
records they should access. Its case-sensitive schema/navigation name must be
`octo_ArticleBundle`.

## Entra ID setup

Create a public client app registration in the same tenant as the Dataverse
environment:

1. Add the redirect URI shown by `chrome.identity.getRedirectURL()`. Its format is
   `https://<extension-id>.chromiumapp.org/`.
2. Add the delegated **Dynamics CRM / user_impersonation** API permission.
3. Add a delegated permission for **Power Automate service** so the extension can
   request a token with the `https://service.flow.microsoft.com/` audience.
4. Grant tenant consent if required by your organization.
5. Record the application (client) ID and tenant ID. Both are entered in the
   extension's Settings view and are not secrets.

No client secret belongs in the extension.

## Local development

### Prerequisites

- Node.js 18 or newer
- Microsoft Edge
- A Dataverse environment containing the expected tables
- An Entra ID app registration configured as described above

### Build

```bash
npm install
npm run build
```

Load `frontend/dist/` as an unpacked extension from `edge://extensions`. Open
**Settings** and enter:

- The Dataverse organization URL, such as
  `https://org8d093c8b.crm.dynamics.com/`.
- The Entra-secured Power Automate direct HTTP trigger URL.
- The Entra tenant ID.
- The public-client application ID.

All four values are validated and stored in `chrome.storage.local`. Sign-in obtains
separate tokens for Dataverse and Power Automate because their required token
audiences differ.

For watch mode:

```bash
npm run dev
```

## Production build

Run:

```bash
cd frontend
npm ci
npm run build
```

## Power Automate inference integration

`inferArticle` in `frontend/src/dataverse/client.ts` posts this body to the configured
Flow endpoint:

```json
{
  "content": "<article>...</article>",
  "metaTags": {
    "og:title": "Example title",
    "article:published_time": "2026-08-25T11:30:00Z"
  }
}
```

The Flow must return a success envelope whose `value` property is a JSON-encoded
string containing these nullable properties:

```json
{
  "success": true,
  "value": "{\"source\":\"Example News\",\"title\":\"Example title\",\"author\":\"Jane Smith\",\"publishDate\":\"2026-08-25T11:30:00Z\",\"body\":\"The extracted article body.\"}"
}
```

The extension supplies the known page URL separately. The trigger's authenticated
caller setting must allow the signed-in tenant users who will use the extension.
