# Storage account for the Functions runtime (blob state, internal queues).
# Name: max 24 chars, lowercase alphanumeric only.
# "articlebriefings" (12) + 6 = 18 chars. ✓
resource "azurerm_storage_account" "storage" {
  name                     = "articlebriefings${random_string.suffix.result}"
  resource_group_name      = azurerm_resource_group.rg.name
  location                 = azurerm_resource_group.rg.location
  account_tier             = "Standard"
  account_replication_type = "LRS"
  min_tls_version          = "TLS1_2"

  # Disable anonymous public blob access (this storage is internal to Functions).
  allow_nested_items_to_be_public = false

  # Disable key-based auth — the function app accesses storage via its
  # system-assigned managed identity (see rbac.tf for the role assignments).
  shared_access_key_enabled = false

  # Subscription policy enforces default-deny network rules on storage.
  # Allow the Functions runtime via AzureServices bypass. No deployer IP
  # needed — deploy.sh uses ZipDeploy (SCM endpoint) instead of blob upload.
  network_rules {
    default_action             = "Deny"
    bypass                     = ["AzureServices"]
  }
}

resource "azurerm_service_plan" "plan" {
  name                = "article-briefings-plan"
  resource_group_name = azurerm_resource_group.rg.name
  location            = azurerm_resource_group.rg.location
  os_type             = "Linux"
  # B1 (Basic) — the subscription policy disables storage public network access,
  # which blocks all external deployment paths on the Y1 Consumption plan (code
  # lives in blob storage there). B1 has its own local file system so ZipDeploy
  # works without storage data-plane access. ~$13/month.
  sku_name            = "B1"
}

resource "azurerm_linux_function_app" "func" {
  name                = local.func_name
  resource_group_name = azurerm_resource_group.rg.name
  location            = azurerm_resource_group.rg.location
  service_plan_id     = azurerm_service_plan.plan.id

  # Use managed identity to access storage — required when key-based auth is
  # disabled on the account (either by Terraform or by subscription policy).
  # The identity block below must be declared before this takes effect.
  storage_account_name       = azurerm_storage_account.storage.name
  storage_uses_managed_identity = true

  # System-assigned managed identity is the principal used for RBAC assignments
  # on Cosmos DB, Azure OpenAI, and Key Vault (see rbac.tf).
  identity {
    type = "SystemAssigned"
  }

  # Route all outbound traffic through the VNet so the function app resolves
  # private DNS zones for storage, Key Vault, and Redis private endpoints.
  virtual_network_subnet_id = azurerm_subnet.integration.id

  site_config {
    application_stack {
      python_version = var.python_version
    }

    # When VNet-integrated, route ALL outbound traffic through the VNet
    # (not just RFC1918). Required for private endpoint DNS resolution.
    vnet_route_all_enabled = true
  }

  app_settings = {
    "FUNCTIONS_WORKER_RUNTIME"    = "python"
    "FUNCTIONS_EXTENSION_VERSION" = "~4"

    # ── Entra ID / JWT validation ──────────────────────────────────────────
    # auth.py validates Bearer tokens against these values.
    "ENTRA_TENANT_ID" = data.azurerm_client_config.current.tenant_id
    "ENTRA_CLIENT_ID" = azuread_application.api.client_id
    "SKIP_AUTH"       = "false"

    # ── Azure OpenAI ────────────────────────────────────────────────────────
    # No API key — the function app uses its managed identity via
    # DefaultAzureCredential (see _get_openai_client in function_app.py).
    "AZURE_OPENAI_ENDPOINT"    = azurerm_cognitive_account.openai.endpoint
    "AZURE_OPENAI_DEPLOYMENT"  = azurerm_cognitive_deployment.gpt41.name
    "AZURE_OPENAI_API_VERSION" = "2024-12-01-preview"

    # ── Cosmos DB ───────────────────────────────────────────────────────────
    # No key — local_authentication_disabled on the account forces managed identity.
    "COSMOS_ENDPOINT"  = azurerm_cosmosdb_account.cosmos.endpoint
    "COSMOS_DATABASE"  = var.cosmos_database
    "COSMOS_CONTAINER" = var.cosmos_container

    # ── MCP OAuth ───────────────────────────────────────────────────────────
    # MCP_CLIENT_SECRET is a Key Vault reference — the runtime resolves it to
    # the actual secret value using the function app's managed identity.
    # The plaintext secret never appears in Azure portal or deployment logs.
    "MCP_CLIENT_ID"     = azuread_application.mcp.client_id
    "MCP_CLIENT_SECRET" = "@Microsoft.KeyVault(VaultName=${azurerm_key_vault.kv.name};SecretName=mcp-client-secret)"
    "MCP_API_SCOPE"     = "api://${azuread_application.api.client_id}/access_as_user"
    "MCP_SERVER_URL"    = "https://${local.func_hostname}/api/mcp"
    "FUNCTIONS_BASE_URL" = "https://${local.func_hostname}/api"

    # ── MCP Redis token/state store ─────────────────────────────────────────
    # Access key auth is disabled by subscription policy; the function app
    # authenticates to Redis via Entra ID managed identity instead.
    "REDIS_HOST" = azurerm_redis_cache.redis.hostname

    # ── VNet / Private Endpoint settings ─────────────────────────────────────
    # Force content (deployment files) to be served over the VNet.
    "WEBSITE_CONTENTOVERVNET" = "1"
    # Use Azure DNS (168.63.129.16) so private DNS zones resolve correctly.
    "WEBSITE_DNS_SERVER"      = "168.63.129.16"
  }
}
