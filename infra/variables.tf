variable "location" {
  description = "Azure region for all resources. Change to any region with Azure OpenAI gpt-4.1 capacity (eastus, eastus2, swedencentral are usually well-stocked)."
  type        = string
  default     = "centralus"
}

variable "resource_group_name" {
  description = "Name of the Azure Resource Group to create."
  type        = string
  default     = "article_briefing"
}

variable "cosmos_database" {
  description = "Cosmos DB database name. Must match COSMOS_DATABASE in local.settings.json."
  type        = string
  default     = "article_briefings_db"
}

variable "cosmos_container" {
  description = "Cosmos DB container name. Must match COSMOS_CONTAINER in local.settings.json."
  type        = string
  default     = "carts"
}

variable "openai_model_version" {
  description = "Azure OpenAI gpt-4.1 model version. Update if a newer version becomes available in your region (az cognitiveservices account deployment list-skus)."
  type        = string
  default     = "2025-04-14"
}

variable "openai_capacity" {
  description = "Provisioned throughput for the gpt-4.1 deployment in thousands of tokens per minute (K TPM)."
  type        = number
  default     = 10
}

variable "python_version" {
  description = "Python runtime version for the Function App."
  type        = string
  default     = "3.11"
}

variable "deployer_ip" {
  description = "Public IP of the machine running terraform apply / deploy.sh. Required to pass through storage and Key Vault firewalls when the subscription policy enforces default-deny network rules."
  type        = string
}

variable "chrome_extension_id" {
  description = "Chrome extension ID for the ArticleBriefing browser extension. Used to build the redirect URI for the SPA app registration."
  type        = string
  default     = "idlpkpoeipmbehaedflialcpkfbalfeo"
}
