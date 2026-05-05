resource "azurerm_cognitive_account" "openai" {
  name                = "article-briefings-oai-${random_string.suffix.result}"
  resource_group_name = azurerm_resource_group.rg.name
  location            = azurerm_resource_group.rg.location
  kind                = "OpenAI"
  sku_name            = "S0"

  # custom_subdomain_name is required for Entra ID token-based access
  # (managed identity). Without it, only key-based auth works.
  custom_subdomain_name = "article-briefings-oai-${random_string.suffix.result}"

  # Disable API key auth — subscription policy enforces this; declaring it
  # explicitly prevents Terraform from trying to drift back to enabled.
  local_auth_enabled = false
}

resource "azurerm_cognitive_deployment" "gpt41" {
  name                 = "gpt-4.1"
  cognitive_account_id = azurerm_cognitive_account.openai.id

  model {
    format  = "OpenAI"
    name    = "gpt-4.1"
    version = var.openai_model_version
  }

  scale {
    # GlobalStandard routes requests across Azure regions for better availability.
    # Capacity is in K TPM (thousands of tokens per minute).
    type     = "GlobalStandard"
    capacity = var.openai_capacity
  }
}
