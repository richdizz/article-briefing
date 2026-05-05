resource "azurerm_cosmosdb_account" "cosmos" {
  name                = "article-briefings-cosmos-${random_string.suffix.result}"
  resource_group_name = azurerm_resource_group.rg.name
  location            = azurerm_resource_group.rg.location
  offer_type          = "Standard"
  kind                = "GlobalDocumentDB"

  # Disable key-based data plane auth entirely — all access must use Entra ID
  # tokens (managed identity in production, az login credential locally).
  # The cosmos_db.py code uses DefaultAzureCredential when COSMOS_KEY is unset,
  # so no code changes are needed for this setting.
  local_authentication_disabled = true

  # Subscription policy (MCAPSGovDeployPolicies) enforces publicNetworkAccess=Disabled.
  # All traffic flows through the private endpoint in the VNet.
  public_network_access_enabled = false

  geo_location {
    location          = azurerm_resource_group.rg.location
    failover_priority = 0
  }

  consistency_policy {
    consistency_level = "Session"
  }
}

resource "azurerm_cosmosdb_sql_database" "db" {
  name                = var.cosmos_database
  resource_group_name = azurerm_resource_group.rg.name
  account_name        = azurerm_cosmosdb_account.cosmos.name
}

resource "azurerm_cosmosdb_sql_container" "container" {
  name                = var.cosmos_container
  resource_group_name = azurerm_resource_group.rg.name
  account_name        = azurerm_cosmosdb_account.cosmos.name
  database_name       = azurerm_cosmosdb_sql_database.db.name

  # Partition key matches the /id path used throughout the backend code.
  partition_key_path = "/id"

  indexing_policy {
    indexing_mode = "consistent"

    included_path {
      path = "/*"
    }

    excluded_path {
      path = "/\"_etag\"/?"
    }
  }
}
