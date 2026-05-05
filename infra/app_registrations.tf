# Stable UUID for the access_as_user OAuth2 scope on the main API app.
# Using random_uuid ensures it's generated once and persisted in Terraform state.
resource "random_uuid" "access_as_user_scope_id" {}

# ── Main app registration (browser extension + backend API) ──────────────────

resource "azuread_application" "api" {
  display_name = "ArticleBriefing"

  # SPA platform enables the PKCE / authorization code flow from
  # chrome.identity.launchWebAuthFlow. Chrome intercepts the chromiumapp.org
  # redirect internally — no redirect page is needed in the extension.
  single_page_application {
    redirect_uris = ["https://${var.chrome_extension_id}.chromiumapp.org/"]
  }

  lifecycle {
    # The Application ID URI (api://<client_id>) is managed by the separate
    # azuread_application_identifier_uri resource to avoid a self-reference.
    # Without this ignore, Terraform would clear identifier_uris on every apply.
    ignore_changes = [identifier_uris]
  }

  api {
    # v2 tokens → aud claim = client_id UUID, which matches ENTRA_CLIENT_ID
    # in the function app app settings and the audience check in auth.py.
    requested_access_token_version = 2

    oauth2_permission_scope {
      admin_consent_description  = "Allow the application to access ArticleBriefing on behalf of the signed-in user."
      admin_consent_display_name = "Access ArticleBriefing"
      enabled                    = true
      id                         = random_uuid.access_as_user_scope_id.result
      type                       = "User"
      user_consent_description   = "Allow this application to access ArticleBriefing on your behalf."
      user_consent_display_name  = "Access ArticleBriefing"
      value                      = "access_as_user"
    }
  }
}

resource "azuread_service_principal" "api" {
  client_id = azuread_application.api.client_id
}

# Sets the Application ID URI to api://<client_id> so the scope URL becomes
# api://<client_id>/access_as_user. This can't be set inline on the application
# resource (would be a self-reference), so it's managed as a separate resource.
resource "azuread_application_identifier_uri" "api" {
  application_id = azuread_application.api.id
  identifier_uri = "api://${azuread_application.api.client_id}"
}

# ── MCP server app registration ───────────────────────────────────────────────

resource "azuread_application" "mcp" {
  display_name = "ArticleBriefing MCP"

  # Confidential client (web platform) for the server-side OAuth code flow.
  # The callback URL is derived from the function app hostname which is
  # computed in locals without depending on the actual resource — no cycle.
  web {
    redirect_uris = ["https://${local.func_hostname}/api/mcp/callback"]
  }

  # Declare that this app will request the access_as_user delegated permission
  # from the ArticleBriefing API app on behalf of the signed-in user. The user
  # sees this on the Entra consent screen during the MCP OAuth flow.
  required_resource_access {
    resource_app_id = azuread_application.api.client_id

    resource_access {
      id   = random_uuid.access_as_user_scope_id.result
      type = "Scope"
    }
  }

  # Ensure the API service principal exists before the MCP app references it.
  depends_on = [azuread_service_principal.api]
}

resource "azuread_service_principal" "mcp" {
  client_id = azuread_application.mcp.client_id
}

# Client secret for the MCP confidential client OAuth flow.
# The value is stored in Key Vault (see keyvault.tf); the function app reads it
# via a Key Vault reference in its app settings — no secret in plaintext config.
#
# To rotate: terraform taint azuread_application_password.mcp && terraform apply
resource "azuread_application_password" "mcp" {
  application_id = azuread_application.mcp.id
  display_name   = "terraform-managed"
  end_date       = "2028-01-01T00:00:00Z"

  lifecycle {
    # Suppress plan diffs from clock drift against the stored end_date.
    # Explicit rotation via terraform taint when the secret needs refreshing.
    ignore_changes = [end_date]
  }
}
