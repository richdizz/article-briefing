# Article Briefing

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Azure Functions](https://img.shields.io/badge/Azure%20Functions-Python%203.11-blue?logo=azure-functions)](https://learn.microsoft.com/en-us/azure/azure-functions/)
[![Edge Extension](https://img.shields.io/badge/Microsoft%20Edge-Extension-green?logo=microsoft-edge)](https://learn.microsoft.com/en-us/microsoft-edge/extensions-chromium/)

A Microsoft Edge browser extension that extracts articles from any news page, saves them into named **carts**, and surfaces those carts via an MCP server to Copilot Studio so an AI agent can read and summarise your saved articles.

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│  Microsoft Edge                                                  │
│                                                                  │
│  ┌──────────────────┐    ┌──────────────────────────────────┐   │
│  │  Content Script  │    │  Side Panel (React SPA)          │   │
│  │  (content.js)    │───▶│  ArticleView / CartView /        │   │
│  │                  │    │  CartDetailView / LoginView       │   │
│  │  Runs on every   │    │                                   │   │
│  │  page; uses      │    │  Entra ID auth via PKCE           │   │
│  │  Readability to  │    │  (chrome.identity.launchWeb       │   │
│  │  extract HTML    │    │   AuthFlow)                       │   │
│  └──────────────────┘    └──────────────┬───────────────────┘   │
│                                         │ fetch (Bearer token)   │
└─────────────────────────────────────────┼───────────────────────┘
                                          │
                          ┌───────────────▼────────────────────────┐
                          │  Azure Functions (Python)               │
                          │                                         │
                          │  POST /api/article      ← AOAI infer   │
                          │  GET  /api/carts         ← list carts  │
                          │  POST /api/carts         ← create cart │
                          │  GET  /api/carts/:id     ← get cart    │
                          │  PATCH /api/carts/:id    ← mutate cart │
                          │  DELETE /api/carts/:id   ← delete cart │
                          │                                         │
                          │  POST /api/mcp           ← MCP tools   │
                          │  GET  /api/mcp/authorize  ─┐            │
                          │  GET  /api/mcp/callback    ├ OAuth flow │
                          │  POST /api/mcp/token       ─┘            │
                          │  GET  /api/mcp/.well-known/...           │
                          │                                         │
                          └────────┬───────────────┬───────────────┘
                                   │               │
                    ┌──────────────▼──┐   ┌────────▼──────────┐
                    │  Azure Cosmos DB │   │  Azure OpenAI     │
                    │  (NoSQL)         │   │  gpt-4.1          │
                    │  carts container │   │                   │
                    └─────────────────┘   └───────────────────┘
                                   │
                    ┌──────────────▼──────────────────┐
                    │  Copilot Studio                  │
                    │  Connects via MCP + Dynamic Auth │
                    │  Tools: list_carts, get_cart     │
                    └─────────────────────────────────┘
```

---

## Components

### `frontend/` — Edge Extension (React + TypeScript + Webpack)

| File | Purpose |
|------|---------|
| `src/sidepanel.tsx` | Extension entry point; mounts the React app |
| `src/App.tsx` | Router: `/login`, `/article`, `/cart`, `/cart/:id` |
| `src/background.ts` | Service worker; opens the side panel on extension icon click |
| `src/content/content-script.ts` | Injected into every page; uses `@mozilla/readability` to extract article HTML + meta tags and send to the side panel via `chrome.runtime.sendMessage`. Debounces SPA navigation (pushState / MutationObserver). URL deduplication prevents re-firing on the same page. |
| `src/views/ArticleView.tsx` | Main view: checks if the current URL is already in the active cart (skipping AI inference if so), otherwise calls `POST /api/article`, displays metadata + body. Button toggles between **Add to cart** and **Remove from cart**. |
| `src/views/CartView.tsx` | Lists all carts; create new cart inline; select active cart. |
| `src/views/CartDetailView.tsx` | Shows articles in a cart; inline rename; drag-and-drop reorder; remove article; delete cart. |
| `src/views/LoginView.tsx` | Initiates Entra ID PKCE auth flow via `chrome.identity.launchWebAuthFlow`. |
| `src/auth/authUtils.ts` | Token storage (`chrome.storage.local`), silent refresh, auth headers. |
| `src/hooks/useSelectedCart.ts` | Reads/writes the active cart reference from `chrome.storage.local`. |
| `src/types/` | Shared TypeScript interfaces (`ArticleMetadata`, `Cart`, `CartArticle`, `CartRef`). |

**Build:** `cd frontend && npm run build` — outputs to `frontend/dist/`.

**Load as unpacked extension:** Edge → `edge://extensions` → Load unpacked → select `frontend/dist/`.

---

### `backend/` — Azure Functions (Python 3.9+)

| File | Purpose |
|------|---------|
| `function_app.py` | Main Functions app. Article inference + all cart CRUD endpoints. Registers the MCP blueprint. |
| `function_mcp.py` | MCP server blueprint. OAuth 2.0 Dynamic Auth flow + MCP JSON-RPC endpoint exposing `list_carts` and `get_cart` tools. |
| `auth.py` | `@require_auth` decorator. Validates Entra ID Bearer tokens via JWKS in production; bypassed by `SKIP_AUTH=true` locally. |
| `cosmos_db.py` | Singleton Cosmos DB `ContainerProxy`. Uses `DefaultAzureCredential` (no key required when key-based auth is disabled on the account). |
| `requirements.txt` | Python dependencies. |
| `host.json` | Functions host config (extension bundle v4). |
| `local.settings.json` | Local dev environment variables (not committed to source control). |

**Run locally:** `cd backend && func start`

---

## Article Inference Flow

1. User opens a news article in Edge.
2. The content script extracts the page using `@mozilla/readability` (strips ads, nav, footers) and sends the Readability HTML (≤ 40 KB) + all meta tags to the side panel.
3. The side panel checks whether the current page URL already exists in the active cart (Cosmos DB lookup). If found, the saved article is displayed immediately — **no AI call**.
4. If not in the cart, `POST /api/article` is called. The backend sends the Readability HTML to Azure OpenAI (gpt-4.1) with a structured extraction prompt. The model returns `{ source, title, author, publishDate, body }`.
5. The user can then **Add to cart** (stored in Cosmos DB) or navigate away.

---

## Cart Data Model (Cosmos DB)

**Database:** `articlesdb`  
**Container:** `carts`  
**Partition key:** `/id` (each cart is its own logical partition)

```json
{
  "id": "<uuid>",
  "userId": "<entra-oid>",
  "name": "My Morning Brief",
  "createdAt": "2026-03-19T10:00:00Z",
  "updatedAt": "2026-03-19T10:05:00Z",
  "articles": [
    {
      "id": "<uuid>",
      "title": "...",
      "author": "...",
      "source": "ESPN",
      "publishDate": "2026-03-19",
      "body": "...",
      "url": "https://...",
      "addedAt": "2026-03-19T10:01:00Z"
    }
  ]
}
```

**PATCH operations** on `/api/carts/:id`:
- `rename` — update cart name
- `add_article` — append article (rejects duplicate URLs with HTTP 409)
- `remove_article` — remove by article id
- `reorder` — reorder articles by providing a full ordered array of article ids

---

## MCP Server (Copilot Studio Integration)

The MCP server runs as part of the same Azure Functions app. It implements the [Model Context Protocol](https://modelcontextprotocol.io/) over streamable HTTP with **OAuth 2.0 Dynamic Auth**, which is the mechanism Copilot Studio uses to authenticate users and call tools on their behalf.

### OAuth Flow

```
Copilot Studio                 MCP Server (/api/mcp/...)      Entra ID
      │                                │                          │
      │─── GET /.well-known/... ──────▶│                          │
      │◀── authorization_servers ──────│                          │
      │                                │                          │
      │─── POST /register ────────────▶│                          │
      │◀── client_id ──────────────────│                          │
      │                                │                          │
      │─── GET /authorize ────────────▶│                          │
      │                                │──── redirect ───────────▶│
      │◀───────────────────────────────│◀─── code ────────────────│
      │        (via /callback)         │  (token exchanged        │
      │                                │   server-side)           │
      │─── POST /token (code) ────────▶│                          │
      │◀── MCP bearer token ───────────│                          │
      │                                │                          │
      │─── POST /mcp (tools/call) ────▶│                          │
      │    Authorization: Bearer <mcp> │                          │
      │◀── tool result ────────────────│                          │
```

Key design: Entra ID tokens are **never sent to Copilot Studio**. The MCP server exchanges the Entra code server-side, stores the Entra token in memory keyed by an opaque MCP token, and only ever returns the opaque MCP token to the agent platform.

### Available Tools

| Tool | Description |
|------|-------------|
| `list_carts` | Returns all carts for the signed-in user (id, name, article count, last updated) |
| `get_cart` | Returns full cart details including all article bodies. Accepts `cart_id` (UUID) or `cart_name` |

### MCP Endpoint URLs

All relative to the Functions host:

| URL | Method | Purpose |
|-----|--------|---------|
| `/api/mcp` | POST | MCP JSON-RPC endpoint (initialize / tools/list / tools/call) |
| `/api/mcp/.well-known/oauth-protected-resource` | GET | RFC 9728 discovery |
| `/api/mcp/.well-known/oauth-authorization-server` | GET | RFC 8414 discovery |
| `/api/mcp/register` | POST | RFC 7591 dynamic client registration |
| `/api/mcp/authorize` | GET | Starts Entra ID auth flow |
| `/api/mcp/callback` | GET | Entra ID redirect callback |
| `/api/mcp/token` | POST | Exchange code for MCP bearer token |

---

## Deployment

Everything is deployed with a single Terraform configuration (under `infra/`) and a helper script (`deploy.sh`). The script handles bootstrapping storage RBAC for Terraform, running `terraform apply`, bundling Python dependencies into the zip package, uploading to blob storage, and setting a time-limited SAS URL for `WEBSITE_RUN_FROM_PACKAGE`.

> **Note:** All Azure infrastructure — including RBAC assignments, Cosmos DB, OpenAI, Key Vault, Redis, the Function App, and both Entra ID app registrations — is fully managed by Terraform. You do **not** need to create anything in the portal manually before running deploy.sh.

---

### Prerequisites

| Tool | Install |
|------|---------|
| [Azure CLI](https://learn.microsoft.com/en-us/cli/azure/install-azure-cli) | `brew install azure-cli` |
| [Terraform](https://developer.hashicorp.com/terraform/install) | `brew tap hashicorp/tap && brew install hashicorp/tap/terraform` |
| [Azure Functions Core Tools v4](https://learn.microsoft.com/en-us/azure/azure-functions/functions-run-local) | `brew tap azure/functions && brew install azure-functions-core-tools@4` |
| Python 3.11 + pip | `brew install python@3.11` |
| Node.js 18+ | `brew install node` |
| jq | `brew install jq` |
| zip | Built in to macOS |

---

### Step 1 — Login and initialise Terraform

```bash
az login
cd infra && terraform init && cd ..
```

---

### Step 2 — Full infrastructure + backend deploy

```bash
./deploy.sh
```

This runs `terraform apply` (creating all Azure resources) and then packages and deploys the backend. After it completes, capture the outputs — you will need several values in the steps below:

```bash
terraform -chdir=infra output
terraform -chdir=infra output -raw mcp_client_secret   # sensitive — keep this safe
```

On subsequent deploys you can use flags to skip steps:

```bash
./deploy.sh --infra-only   # terraform apply only, no code deploy
./deploy.sh --app-only     # re-package and deploy backend only, no terraform
```

---

### Step 3 — Update `frontend/.env.production`

Copy the example file and fill in the values from `terraform output`:

```bash
cp frontend/.env.production.example frontend/.env.production
```

```env
BACKEND_BASE_URL=https://<function_app_url>/api
AUTH_CLIENT_ID=<api_app_client_id>
AUTH_TENANT_ID=<entra_tenant_id>
```

---

### Step 4 — Build the frontend extension

```bash
cd frontend && npm install && npm run build && cd ..
```

Output is written to `frontend/dist/`.

---

### Step 5 — Load the extension in Edge and get the extension ID

1. Open Edge and navigate to `edge://extensions`.
2. Enable **Developer mode** (toggle in the lower-left corner).
3. Click **Load unpacked** and select the `frontend/dist/` folder.
4. Note the **Extension ID** shown on the extension card (a 32-character string like `abcdefghijklmnopabcdefghijklmnop`).

---

### Step 6 — Update the ArticleBriefing redirect URI  *(manual, required)*

Terraform creates the app registration with a placeholder redirect URI because the real extension ID is only known after you first load the extension in Edge. You must update it before sign-in will work.

1. Go to the [Azure Portal](https://portal.azure.com) → **Microsoft Entra ID** → **App registrations**.
2. Open **ArticleBriefing**.
3. Click **Authentication** → under **Single-page application**, find the redirect URI containing `placeholder.chromiumapp.org`.
4. Replace it with: `https://<your-extension-id>.chromiumapp.org/`
5. Click **Save**.

---

### Step 7 — Verify the deployment

Sign in to the extension, open a news article in Edge, and confirm the article panel loads and the **Add to cart** button works. You can also check which functions are registered:

```bash
az functionapp function list \
  --resource-group article_briefing \
  --name <func_name> \
  --query "[].name" -o tsv
```

---

### Redeploying after code changes

```bash
# Backend only (re-bundles Python deps, sets a fresh 7-day SAS token)
./deploy.sh --app-only

# Frontend only
cd frontend && npm run build
# Then reload the extension: edge://extensions → click the reload icon
```

> **SAS token expiry:** `WEBSITE_RUN_FROM_PACKAGE` uses a user-delegation SAS capped at 7 days by Azure. Run `./deploy.sh --app-only` before it expires to keep the function app running.

---

### Infrastructure overview (`infra/`)

| File | Resources |
|------|-----------|
| `main.tf` | Provider config, `random_string` suffix, resource group |
| `variables.tf` | Region, resource group name, Cosmos DB names, OpenAI model version |
| `functions.tf` | Storage account + Consumption plan + Linux Function App (Python 3.11, managed identity) |
| `cosmos.tf` | Cosmos DB account + database + `carts` container (`/id` partition key) |
| `openai.tf` | Azure OpenAI account + `gpt-4.1` deployment |
| `keyvault.tf` | Key Vault + `mcp-client-secret` and `redis-url` secrets |
| `redis.tf` | Azure Cache for Redis (Basic C1, TLS-only) — MCP token/state store |
| `networking.tf` | VNet + private endpoints for storage, Key Vault, and Redis |
| `app_registrations.tf` | Two Entra ID app registrations: ArticleBriefing API + ArticleBriefing MCP |
| `rbac.tf` | All RBAC assignments (Cosmos, OpenAI, Key Vault, Storage) |
| `outputs.tf` | All output values + post-apply checklist |

---

## Local Development

### Environment variables (`backend/local.settings.json`)

Copy the example file and fill in your values (available from `terraform -chdir=infra output` after running `deploy.sh`):

```bash
cp backend/local.settings.json.example backend/local.settings.json
```

```json
{
  "IsEncrypted": false,
  "Values": {
    "AzureWebJobsStorage": "UseDevelopmentStorage=true",
    "FUNCTIONS_WORKER_RUNTIME": "python",
    "SKIP_AUTH": "true",
    "ENTRA_TENANT_ID": "<entra_tenant_id>",
    "ENTRA_CLIENT_ID": "<api_app_client_id>",
    "AZURE_OPENAI_ENDPOINT": "<openai_endpoint>",
    "AZURE_OPENAI_DEPLOYMENT": "gpt-4.1",
    "AZURE_OPENAI_API_VERSION": "2024-12-01-preview",
    "COSMOS_ENDPOINT": "<cosmos_endpoint>",
    "COSMOS_DATABASE": "article_briefings_db",
    "COSMOS_CONTAINER": "carts",
    "MCP_CLIENT_ID": "<mcp_app_client_id>",
    "MCP_CLIENT_SECRET": "<terraform output -raw mcp_client_secret>",
    "MCP_API_SCOPE": "api://<api_app_client_id>/access_as_user",
    "MCP_SERVER_URL": "https://<tunnel>.devtunnels.ms/api/mcp",
    "FUNCTIONS_BASE_URL": "http://localhost:7071/api"
  }
}
```

> **Data-plane access for local dev:** your personal identity needs the same roles as the function app's managed identity. Grant them once:
> ```bash
> # Cosmos DB Built-in Data Contributor
> az cosmosdb sql role assignment create \
>   --account-name <cosmos_account_name> \
>   --resource-group article_briefing \
>   --role-definition-id 00000000-0000-0000-0000-000000000002 \
>   --principal-id $(az ad signed-in-user show --query id -o tsv) \
>   --scope /subscriptions/<sub>/resourceGroups/article_briefing/providers/Microsoft.DocumentDB/databaseAccounts/<cosmos_account_name>
>
> # Cognitive Services OpenAI User
> az role assignment create \
>   --role "Cognitive Services OpenAI User" \
>   --assignee $(az ad signed-in-user show --query id -o tsv) \
>   --scope /subscriptions/<sub>/resourceGroups/article_briefing/providers/Microsoft.CognitiveServices/accounts/<openai_account_name>
> ```

### Run locally

```bash
# Backend
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
func start

# Frontend watch build (separate terminal)
cd frontend && npm run dev
# After each change, reload the extension: edge://extensions → reload
```

For the MCP server to be reachable by Copilot Studio during local dev, expose port 7071 via a public tunnel:

```
Ctrl+Shift+P → Dev Tunnels: Create Tunnel → port 7071 → public
```

Then update `MCP_SERVER_URL` in `local.settings.json` with the tunnel URL.

---

### Local dev environment variables reference

| Variable | Description |
|----------|-------------|
| `ENTRA_TENANT_ID` | Entra ID tenant ID |
| `ENTRA_CLIENT_ID` | Client ID of the **ArticleBriefing API** app registration |
| `AZURE_OPENAI_ENDPOINT` | Azure OpenAI endpoint URL |
| `AZURE_OPENAI_API_KEY` | API key (local dev only; production uses managed identity) |
| `AZURE_OPENAI_DEPLOYMENT` | Deployment name (e.g. `gpt-4.1`) |
| `AZURE_OPENAI_API_VERSION` | API version (e.g. `2024-12-01-preview`) |
| `COSMOS_ENDPOINT` | Cosmos DB account URL |
| `COSMOS_DATABASE` | Database name |
| `COSMOS_CONTAINER` | Container name |
| `MCP_CLIENT_ID` | Client ID of the **ArticleBriefing MCP** app registration |
| `MCP_CLIENT_SECRET` | Client secret of the MCP app registration |
| `MCP_API_SCOPE` | API scope, e.g. `api://<entra-client-id>/access_as_user` |
| `MCP_SERVER_URL` | Full public URL of the MCP endpoint |
| `FUNCTIONS_BASE_URL` | Base URL for internal API calls |
| `SKIP_AUTH` | Set `true` locally to bypass JWT validation |

---

### Connecting to Copilot Studio

1. Ensure the MCP server is reachable (deployed backend or dev tunnel).
2. In Copilot Studio → **Actions** → **Add an action** → **Model Context Protocol**.
3. Enter the MCP endpoint URL: `https://<function_app_url>/api/mcp`
4. Copilot Studio probes the `.well-known` endpoints, registers itself dynamically, and walks through the OAuth flow.
5. After authentication, the `list_carts` and `get_cart` tools are available for use in agent topics.

---

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines on reporting bugs, requesting features, and submitting pull requests.

---

## Security

Please do not open public issues for security vulnerabilities. See [SECURITY.md](SECURITY.md) for the responsible disclosure process and security design notes.

---

## License

This project is licensed under the [MIT License](LICENSE).
