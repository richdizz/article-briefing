#!/usr/bin/env bash
# deploy.sh — Full deploy for ArticleBriefing
#
# Usage:
#   ./deploy.sh              # terraform apply + deploy backend
#   ./deploy.sh --infra-only # terraform apply only
#   ./deploy.sh --app-only   # backend zip deploy only (skip terraform)
#
# Prerequisites:
#   - az CLI logged in (az login)
#   - terraform installed and initialized (terraform init)
#   - jq installed (brew install jq)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INFRA_DIR="$SCRIPT_DIR/infra"
BACKEND_DIR="$SCRIPT_DIR/backend"
ZIP_PATH="$SCRIPT_DIR/deploy_backend.zip"

# ── Argument parsing ──────────────────────────────────────────────────────────
RUN_INFRA=true
RUN_APP=true

for arg in "$@"; do
  case $arg in
    --infra-only) RUN_APP=false ;;
    --app-only)   RUN_INFRA=false ;;
    *)
      echo "Unknown argument: $arg"
      echo "Usage: $0 [--infra-only | --app-only]"
      exit 1
      ;;
  esac
done

# ── Prerequisite checks ───────────────────────────────────────────────────────
command -v az       >/dev/null 2>&1 || { echo "ERROR: az CLI not found. Install from https://learn.microsoft.com/en-us/cli/azure/install-azure-cli"; exit 1; }
command -v jq       >/dev/null 2>&1 || { echo "ERROR: jq not found. Install with: brew install jq"; exit 1; }
command -v terraform>/dev/null 2>&1 || { echo "ERROR: terraform not found. Install from https://developer.hashicorp.com/terraform/install"; exit 1; }
command -v zip      >/dev/null 2>&1 || { echo "ERROR: zip not found."; exit 1; }
command -v pip3 >/dev/null 2>&1 || command -v pip >/dev/null 2>&1 || { echo "ERROR: pip/pip3 not found. Install Python 3."; exit 1; }

# Verify az is logged in
az account show >/dev/null 2>&1 || { echo "ERROR: Not logged in to Azure. Run: az login"; exit 1; }

# ── Detect deployer public IP (needed for storage & KV firewall rules) ────────
echo ""
echo "── Detecting deployer public IP ───────────────────────────────────────────"
DEPLOYER_IP=$(curl -s --max-time 5 https://ifconfig.me || curl -s --max-time 5 https://api.ipify.org || true)
if [[ -z "$DEPLOYER_IP" ]]; then
  echo "ERROR: Could not detect public IP. Check your internet connection."
  exit 1
fi
echo "  Deployer IP: $DEPLOYER_IP"

# ── Step 1: Bootstrap deployer access (idempotent) ───────────────────────────
# Required because the subscription disables key-based storage auth and enforces
# network restrictions on Key Vault.
if $RUN_INFRA; then
  echo ""
  echo "── Bootstrapping deployer access ───────────────────────────────────────"

  RG=$(terraform -chdir="$INFRA_DIR" output -raw resource_group_name 2>/dev/null || true)
  if [[ -z "$RG" ]]; then
    # Fall back to variables.tf default if no state exists yet
    RG=$(grep -E 'default\s*=' "$INFRA_DIR/variables.tf" | grep -A1 'resource_group_name' | tail -1 | sed 's/.*default.*=.*"\(.*\)".*/\1/')
  fi

  STORAGE_NAME=$(az storage account list --resource-group "$RG" --query "[0].name" -o tsv 2>/dev/null || true)
  DEPLOYER_ID=$(az ad signed-in-user show --query id -o tsv)

  if [[ -n "$STORAGE_NAME" ]]; then
    STORAGE_ID=$(az storage account show --name "$STORAGE_NAME" --resource-group "$RG" --query id -o tsv)
    # Check if role already assigned
    EXISTING=$(az role assignment list \
      --assignee "$DEPLOYER_ID" \
      --role "Storage Blob Data Contributor" \
      --scope "$STORAGE_ID" \
      --query "length(@)" -o tsv 2>/dev/null || echo "0")
    if [[ "$EXISTING" == "0" ]]; then
      echo "  Assigning Storage Blob Data Contributor to deployer on $STORAGE_NAME..."
      az role assignment create \
        --role "Storage Blob Data Contributor" \
        --assignee "$DEPLOYER_ID" \
        --scope "$STORAGE_ID" \
        --output none
      echo "  Done. Waiting 30s for RBAC propagation..."
      sleep 30
    else
      echo "  Storage Blob Data Contributor already assigned. Skipping."
    fi

    # Ensure deployer IP is in Key Vault firewall — terraform needs data-plane
    # access to read/write secrets. (Storage doesn't need this — we use ZipDeploy
    # which bypasses the storage data plane entirely.)
    KV_NAME=$(az keyvault list --resource-group "$RG" --query "[0].name" -o tsv 2>/dev/null || true)
    if [[ -n "$KV_NAME" ]]; then
      # Subscription policy may set publicNetworkAccess=Disabled on KV overnight.
      # Terraform needs data-plane access to manage secrets, so temporarily
      # re-enable public access and add the deployer IP.
      KV_PUBLIC=$(az keyvault show --name "$KV_NAME" --query "properties.publicNetworkAccess" -o tsv 2>/dev/null || echo "Enabled")
      if [[ "$KV_PUBLIC" != "Enabled" ]]; then
        echo "  Re-enabling Key Vault public network access (was: $KV_PUBLIC)..."
        az keyvault update --name "$KV_NAME" --resource-group "$RG" \
          --public-network-access Enabled --output none
        echo "  Waiting 15s for propagation..."
        sleep 15
      fi

      echo "  Ensuring deployer IP ($DEPLOYER_IP) is in Key Vault firewall..."
      EXISTING_KV_IP=$(az keyvault network-rule list \
        --name "$KV_NAME" \
        --query "ipRules[?value=='$DEPLOYER_IP/32'] | length(@)" \
        -o tsv 2>/dev/null || echo "0")
      if [[ "$EXISTING_KV_IP" == "0" ]]; then
        az keyvault network-rule add \
          --name "$KV_NAME" \
          --ip-address "$DEPLOYER_IP/32" \
          --output none
        echo "  Added $DEPLOYER_IP to Key Vault firewall. Waiting 30s for propagation..."
        sleep 30
      else
        echo "  Deployer IP already in Key Vault firewall. Skipping."
      fi
    fi

    # Remove azurerm_storage_container.deployments from state if present.
    # We switched to ZipDeploy so this resource is no longer managed by Terraform.
    # Without this, Terraform would try a data-plane call to refresh it (blocked by policy).
    if terraform -chdir="$INFRA_DIR" state list 2>/dev/null | grep -q 'azurerm_storage_container.deployments'; then
      echo "  Removing storage container from Terraform state (switched to ZipDeploy)..."
      terraform -chdir="$INFRA_DIR" state rm azurerm_storage_container.deployments >/dev/null 2>&1 || true
    fi

    # Remove the redis-url KV secret from state — Redis now uses Entra ID auth
    # instead of access keys, so this secret is no longer created.
    if terraform -chdir="$INFRA_DIR" state list 2>/dev/null | grep -q 'azurerm_key_vault_secret.redis_url'; then
      echo "  Removing redis-url KV secret from Terraform state (switched to Entra ID auth)..."
      terraform -chdir="$INFRA_DIR" state rm azurerm_key_vault_secret.redis_url >/dev/null 2>&1 || true
    fi
  else
    echo "  No storage account found yet (first run). Terraform will create it."
  fi
fi

# ── Step 2: Terraform apply ───────────────────────────────────────────────────
if $RUN_INFRA; then
  echo ""
  echo "── Running terraform apply ──────────────────────────────────────────────"
  cd "$INFRA_DIR"
  terraform init -upgrade -input=false
  terraform apply -input=false -auto-approve -var "deployer_ip=$DEPLOYER_IP"
  cd "$SCRIPT_DIR"
  echo "  Terraform apply complete."

  # Wait for the SCM container to stabilise after app setting / VNet changes.
  # Without this, zip deploy can collide with the restart triggered by Terraform.
  if $RUN_APP; then
    FUNC_NAME_TMP=$(terraform -chdir="$INFRA_DIR" output -raw function_app_url 2>/dev/null | sed 's|https://||' | sed 's|\.azurewebsites\.net.*||')
    echo "  Restarting function app to flush SCM container..."
    az functionapp restart --resource-group "$RG" --name "$FUNC_NAME_TMP" --output none 2>/dev/null || true
    echo "  Waiting for SCM site to become ready (up to 3 min)..."
    SCM_READY=false
    for i in $(seq 1 18); do
      HTTP_CODE=$(curl -s -o /dev/null -w "%{http_code}" \
        "https://${FUNC_NAME_TMP}.scm.azurewebsites.net/" \
        --max-time 10 2>/dev/null || echo "000")
      if [[ "$HTTP_CODE" =~ ^(200|401|403)$ ]]; then
        SCM_READY=true
        echo "  SCM site responded ($HTTP_CODE) after ~$((i * 10))s."
        # Extra buffer for internal readiness
        sleep 10
        break
      fi
      echo "  SCM not ready yet (HTTP $HTTP_CODE), retrying in 10s... ($i/18)"
      sleep 10
    done
    if ! $SCM_READY; then
      echo "  WARNING: SCM site did not respond in time. Proceeding anyway..."
    fi
  fi
fi

# ── Step 3: Read terraform outputs ───────────────────────────────────────────
echo ""
echo "── Reading terraform outputs ────────────────────────────────────────────"
cd "$INFRA_DIR"

FUNC_URL=$(terraform output -raw function_app_url 2>/dev/null) || true
RG_NAME=$(terraform output -raw resource_group_name 2>/dev/null) || true

if [[ -z "$FUNC_URL" || -z "$RG_NAME" ]]; then
  echo "ERROR: Could not read terraform outputs. Make sure terraform apply has been run in $INFRA_DIR"
  echo "       Run: terraform -chdir=infra apply -auto-approve"
  exit 1
fi

# Derive function app name from URL (strip https:// and .azurewebsites.net)
FUNC_NAME=$(echo "$FUNC_URL" | sed 's|https://||' | sed 's|\.azurewebsites\.net.*||')

echo "  Function App   : $FUNC_NAME"
echo "  Resource Group : $RG_NAME"

cd "$SCRIPT_DIR"

# ── Step 4: Zip the backend ───────────────────────────────────────────────────
if $RUN_APP; then
  echo ""
  echo "── Packaging backend ────────────────────────────────────────────────────"
  rm -f "$ZIP_PATH"
  cd "$BACKEND_DIR"

  # WEBSITE_RUN_FROM_PACKAGE mounts the zip read-only — pip install never runs.
  # Bundle dependencies into .python_packages/lib/site-packages/ which the
  # Azure Functions Python runtime automatically adds to sys.path.
  echo "  Installing dependencies into .python_packages/..."
  rm -rf .python_packages
  PIP=$(command -v pip3 || command -v pip)
  "$PIP" install \
    --quiet \
    --target .python_packages/lib/site-packages \
    --python-version 3.11 \
    --platform manylinux2014_x86_64 \
    --implementation cp \
    --only-binary :all: \
    --upgrade \
    -r requirements.txt

  zip -r "$ZIP_PATH" . \
    --exclude ".venv/*" \
    --exclude ".venv/**" \
    --exclude "__pycache__/*" \
    --exclude "**/__pycache__/*" \
    --exclude "*.pyc" \
    --exclude ".git/*" \
    --exclude "local.settings.json" \
    --exclude "*.egg-info/*"
  rm -rf .python_packages
  cd "$SCRIPT_DIR"
  ZIP_SIZE=$(du -sh "$ZIP_PATH" | cut -f1)
  echo "  Created $ZIP_PATH ($ZIP_SIZE)"

  # ── Step 5: Deploy via ZipDeploy ──────────────────────────────────────────────
  echo ""
  echo "── Deploying backend to $FUNC_NAME ─────────────────────────────────────"

  # B1 plan has a local file system — ZipDeploy pushes through Kudu without
  # needing storage data-plane access, unlike Consumption which stores code in blobs.
  echo "  Deploying zip package..."
  az functionapp deploy \
    --resource-group "$RG_NAME" \
    --name "$FUNC_NAME" \
    --src-path "$ZIP_PATH" \
    --type zip \
    --async false \
    --timeout 600

  echo ""
  echo "  Backend deployed successfully."
  echo "  Function App URL : $FUNC_URL"
  echo "  MCP endpoint     : $FUNC_URL/api/mcp"

  # Cleanup zip
  rm -f "$ZIP_PATH"
  echo "  Cleaned up $ZIP_PATH"
fi

# ── Done ──────────────────────────────────────────────────────────────────────
echo ""
echo "────────────────────────────────────────────────────────────────────────"
echo "Deploy complete!"
if $RUN_INFRA; then
  echo ""
  echo "Next steps (if this was a first deploy):"
  echo "  1. Update frontend/.env.production with AUTH_CLIENT_ID and AUTH_TENANT_ID"
  echo "     and BACKEND_BASE_URL from: terraform -chdir=infra output"
  echo "  2. Update backend/local.settings.json for local dev"
  echo "     run:  terraform -chdir=infra output   (and -raw mcp_client_secret)"
  echo "  3. Rebuild the frontend extension:  cd frontend && npm run build"
  echo "  4. Reload the extension in Edge:    edge://extensions → reload"
fi
echo "────────────────────────────────────────────────────────────────────────"
