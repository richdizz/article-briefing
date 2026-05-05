# Azure Cache for Redis — persistent store for MCP OAuth state and tokens.
#
# Replaces the in-memory dicts in function_mcp.py so sessions survive worker
# restarts, cold starts, and horizontal scale-out on the Consumption plan.
#
# SKU: Basic C1 (~$55/month)
#   Single node, no replica, no persistence — acceptable for ephemeral token
#   storage where losing entries just triggers a re-auth, not data loss.
#   Upgrade to Standard C1 (~$110/month) for a 99.9% SLA and automatic
#   primary/replica failover if uptime is a concern.
resource "azurerm_redis_cache" "redis" {
  name                = "article-briefings-redis-${random_string.suffix.result}"
  resource_group_name = azurerm_resource_group.rg.name
  location            = azurerm_resource_group.rg.location
  capacity            = 1
  family              = "C"
  sku_name            = "Basic"

  # Always use TLS — the redis Python client connects via rediss:// (port 6380).
  enable_non_ssl_port = false
  minimum_tls_version = "1.2"

  redis_configuration {
    # Enable Entra ID (managed identity) authentication.
    # Access key auth is disabled by subscription policy, so this is required.
    active_directory_authentication_enabled = true
  }
}
