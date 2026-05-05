# All RBAC assignments for the function app's system-assigned managed identity.
# Kept in a dedicated file so resource definitions (cosmos.tf, openai.tf,
# keyvault.tf, functions.tf) stay clean and there are no circular references.

# ── Cosmos DB ────────────────────────────────────────────────────────────────
# "Cosmos DB Built-in Data Contributor" is a data-plane role (not ARM RBAC) and
# must be assigned via azurerm_cosmosdb_sql_role_assignment, not
# azurerm_role_assignment. The well-known role GUID is always the same.
resource "azurerm_cosmosdb_sql_role_assignment" "func_cosmos" {
  resource_group_name = azurerm_resource_group.rg.name
  account_name        = azurerm_cosmosdb_account.cosmos.name
  role_definition_id  = "${azurerm_cosmosdb_account.cosmos.id}/sqlRoleDefinitions/00000000-0000-0000-0000-000000000002"
  principal_id        = azurerm_linux_function_app.func.identity[0].principal_id
  scope               = azurerm_cosmosdb_account.cosmos.id
}

# ── Azure OpenAI ─────────────────────────────────────────────────────────────
resource "azurerm_role_assignment" "func_openai" {
  scope                = azurerm_cognitive_account.openai.id
  role_definition_name = "Cognitive Services OpenAI User"
  principal_id         = azurerm_linux_function_app.func.identity[0].principal_id
}

# ── Key Vault ────────────────────────────────────────────────────────────────
# "Key Vault Secrets User" allows the runtime to resolve Key Vault references
# in app settings (e.g. MCP_CLIENT_SECRET).
resource "azurerm_role_assignment" "func_kv" {
  scope                = azurerm_key_vault.kv.id
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_linux_function_app.func.identity[0].principal_id
}

# ── Storage Account ───────────────────────────────────────────────────────────
# The Functions runtime needs three data-plane roles on the backing storage
# account when key-based auth is disabled and storage_uses_managed_identity=true.
#   Blob  — checkpoint files, task hub state
#   Queue — trigger/message delivery
#   Table — distributed lock state (Durable Functions uses this too)
resource "azurerm_role_assignment" "func_storage_blob" {
  scope                = azurerm_storage_account.storage.id
  role_definition_name = "Storage Blob Data Owner"
  principal_id         = azurerm_linux_function_app.func.identity[0].principal_id
}

resource "azurerm_role_assignment" "func_storage_queue" {
  scope                = azurerm_storage_account.storage.id
  role_definition_name = "Storage Queue Data Contributor"
  principal_id         = azurerm_linux_function_app.func.identity[0].principal_id
}

resource "azurerm_role_assignment" "func_storage_table" {
  scope                = azurerm_storage_account.storage.id
  role_definition_name = "Storage Table Data Contributor"
  principal_id         = azurerm_linux_function_app.func.identity[0].principal_id
}

# Allow the deployer (terraform plan/apply + deploy.sh) to:
#   - Read storage data-plane properties (needed for terraform plan when key auth is disabled)
#   - Upload deployment zip packages to the deployments container
resource "azurerm_role_assignment" "deployer_storage_blob" {
  scope                = azurerm_storage_account.storage.id
  role_definition_name = "Storage Blob Data Contributor"
  principal_id         = data.azurerm_client_config.current.object_id
}

# ── Redis ───────────────────────────────────────────────────────────────────────
# Data-plane access to Redis requires an access policy assignment, not an ARM
# RBAC role. The built-in "Data Contributor" policy grants read/write access.
resource "azurerm_redis_cache_access_policy_assignment" "func_redis" {
  name               = "func-data-contributor"
  redis_cache_id     = azurerm_redis_cache.redis.id
  access_policy_name = "Data Contributor"
  object_id          = azurerm_linux_function_app.func.identity[0].principal_id
  object_id_alias    = "FunctionApp"
}
