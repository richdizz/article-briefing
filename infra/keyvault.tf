# Key Vault name: max 24 chars, alphanumeric + hyphens.
# "article-brief-kv-" (14) + 6 = 20 chars. ✓
resource "azurerm_key_vault" "kv" {
  name                       = "article-brief-kv-${random_string.suffix.result}"
  resource_group_name        = azurerm_resource_group.rg.name
  location                   = azurerm_resource_group.rg.location
  tenant_id                  = data.azurerm_client_config.current.tenant_id
  sku_name                   = "standard"
  soft_delete_retention_days = 7
  purge_protection_enabled   = false

  # Use RBAC for access control rather than legacy access policies.
  # The function app's managed identity is granted "Key Vault Secrets User"
  # in rbac.tf; the deployer gets "Key Vault Secrets Officer" below.
  enable_rbac_authorization = true

  # Subscription policy enforces default-deny network rules on Key Vault.
  # Allow the Functions runtime (AzureServices bypass), the deployer IP,
  # and the VNet integration subnet (for KV reference resolution at runtime).
  network_acls {
    bypass                     = "AzureServices"
    default_action             = "Deny"
    ip_rules                   = [var.deployer_ip]
    virtual_network_subnet_ids = [azurerm_subnet.integration.id]
  }
}

# Allow the principal running terraform apply to write secrets.
# This is needed so the MCP client secret (created here) can be stored.
resource "azurerm_role_assignment" "deployer_kv" {
  scope                = azurerm_key_vault.kv.id
  role_definition_name = "Key Vault Secrets Officer"
  principal_id         = data.azurerm_client_config.current.object_id
}

# Store the MCP app registration's client secret in Key Vault.
# The function app app setting references this via:
#   @Microsoft.KeyVault(VaultName=...;SecretName=mcp-client-secret)
# so the plaintext value never appears in function app config.
resource "azurerm_key_vault_secret" "mcp_client_secret" {
  name         = "mcp-client-secret"
  value        = azuread_application_password.mcp.value
  key_vault_id = azurerm_key_vault.kv.id

  # Ensure the deployer RBAC assignment is in place before writing the secret.
  depends_on = [azurerm_role_assignment.deployer_kv]
}
