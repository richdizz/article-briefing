terraform {
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 3.100"
    }
    azuread = {
      source  = "hashicorp/azuread"
      version = "~> 2.50"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }
}

provider "azurerm" {
  # Use Entra ID (Azure AD) for all storage data-plane operations instead of
  # access keys. Required when the subscription policy or the storage account
  # itself has key-based authentication disabled.
  storage_use_azuread = true

  features {
    key_vault {
      # Allow terraform destroy to fully remove the vault (safe for dev; set to
      # false in production to protect against accidental deletion).
      purge_soft_delete_on_destroy    = true
      recover_soft_deleted_key_vaults = true
    }
  }
}

provider "azuread" {}

# Used to obtain the current deployer's tenant_id and object_id for RBAC.
data "azurerm_client_config" "current" {}

# 6-char lowercase alphanumeric suffix for globally-unique resource names.
resource "random_string" "suffix" {
  length  = 6
  special = false
  upper   = false
}

resource "azurerm_resource_group" "rg" {
  name     = var.resource_group_name
  location = var.location
}

locals {
  # Pre-compute the Function App name and hostname so app_registrations.tf can
  # reference them as a redirect URI without creating a circular dependency on
  # the azurerm_linux_function_app resource itself.
  func_name     = "article-briefings-${random_string.suffix.result}"
  func_hostname = "${local.func_name}.azurewebsites.net"
}
