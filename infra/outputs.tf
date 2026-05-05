output "storage_account_name" {
  description = "Name of the Azure Storage Account backing the Function App. Used by deploy.sh to upload the backend package blob."
  value       = azurerm_storage_account.storage.name
}

output "function_app_url" {
  description = "Base URL of the deployed Function App."
  value       = "https://${local.func_hostname}"
}

output "resource_group_name" {
  description = "Name of the Azure Resource Group."
  value       = azurerm_resource_group.rg.name
}

output "mcp_server_url" {
  description = "MCP endpoint. Use as MCP_SERVER_URL in local.settings.json when testing against the deployed server."
  value       = "https://${local.func_hostname}/api/mcp"
}

output "api_app_client_id" {
  description = "ArticleBriefing API app registration client ID. Update CLIENT_ID in frontend/src/auth/authUtils.ts and ENTRA_CLIENT_ID in backend/local.settings.json."
  value       = azuread_application.api.client_id
}

output "mcp_app_client_id" {
  description = "ArticleBriefing MCP app registration client ID. Update MCP_CLIENT_ID in backend/local.settings.json."
  value       = azuread_application.mcp.client_id
}

output "entra_tenant_id" {
  description = "Entra ID tenant ID. Update TENANT_ID in frontend/src/auth/authUtils.ts."
  value       = data.azurerm_client_config.current.tenant_id
}

output "cosmos_endpoint" {
  description = "Cosmos DB endpoint. Update COSMOS_ENDPOINT in backend/local.settings.json."
  value       = azurerm_cosmosdb_account.cosmos.endpoint
}

output "openai_endpoint" {
  description = "Azure OpenAI endpoint. Update AZURE_OPENAI_ENDPOINT in backend/local.settings.json."
  value       = azurerm_cognitive_account.openai.endpoint
}

output "key_vault_name" {
  description = "Key Vault name. The MCP client secret is stored as 'mcp-client-secret'."
  value       = azurerm_key_vault.kv.name
}

# Marked sensitive so it doesn't print to the terminal by default.
# Retrieve with: terraform output -raw mcp_client_secret
output "mcp_client_secret" {
  description = "MCP client secret value. Update MCP_CLIENT_SECRET in backend/local.settings.json for local development."
  value       = azuread_application_password.mcp.value
  sensitive   = true
}

output "next_steps" {
  description = "Manual steps required after terraform apply."
  value       = <<-EOT

    ── Post-apply checklist ─────────────────────────────────────────────────

    1. Update the browser extension redirect URI:
         Portal → App registrations → ArticleBriefing → Authentication
         Change "placeholder.chromiumapp.org" to your actual extension ID.
         (The extension ID is only known after first installation in Edge.)

    2. Update frontend/.env.production:
         AUTH_CLIENT_ID=${azuread_application.api.client_id}
         AUTH_TENANT_ID=${data.azurerm_client_config.current.tenant_id}
         BACKEND_BASE_URL=https://${local.func_hostname}/api

    3. Update backend/local.settings.json for local development:
         ENTRA_CLIENT_ID        = "${azuread_application.api.client_id}"
         AZURE_OPENAI_ENDPOINT  = "${azurerm_cognitive_account.openai.endpoint}"
         COSMOS_ENDPOINT        = "${azurerm_cosmosdb_account.cosmos.endpoint}"
         MCP_CLIENT_ID          = "${azuread_application.mcp.client_id}"
         MCP_CLIENT_SECRET      = (run: terraform output -raw mcp_client_secret)
         MCP_API_SCOPE          = "api://${azuread_application.api.client_id}/access_as_user"
         MCP_SERVER_URL         = "https://${local.func_hostname}/api/mcp"
         FUNCTIONS_BASE_URL     = "https://${local.func_hostname}/api"

    4. Grant yourself Cosmos DB access for local development:
         az cosmosdb sql role assignment create \
           --account-name ${azurerm_cosmosdb_account.cosmos.name} \
           --resource-group ${azurerm_resource_group.rg.name} \
           --role-definition-id 00000000-0000-0000-0000-000000000002 \
           --principal-id $(az ad signed-in-user show --query id -o tsv) \
           --scope ${azurerm_cosmosdb_account.cosmos.id}

    5. Grant yourself Azure OpenAI access for local development:
         az role assignment create \
           --role "Cognitive Services OpenAI User" \
           --assignee $(az ad signed-in-user show --query id -o tsv) \
           --scope ${azurerm_cognitive_account.openai.id}

    6. Deploy the function app code (bundles Python deps + blob SAS deploy):
         ./deploy.sh --app-only

    ─────────────────────────────────────────────────────────────────────────
  EOT
}
