const STORAGE_KEY = "articlebriefing.settings";
const LEGACY_ORG_URL_KEY = "articlebriefing.dataverseOrgUrl";

export interface AppSettings {
  tenantId: string;
  clientId: string;
  dataverseOrgUrl: string;
  flowInferenceUrl: string;
}

function normalizeGuid(value: string, label: string): string {
  const guid = value.trim().toLowerCase();
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(guid)) {
    throw new Error(`Enter a valid ${label}.`);
  }
  return guid;
}

export function normalizeDataverseOrgUrl(value: string): string {
  const input = value.trim();
  const candidate = input.includes("://") ? input : `https://${input}`;

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new Error("Enter a valid Dataverse organization URL.");
  }

  if (
    url.protocol !== "https:" ||
    !url.hostname.toLowerCase().endsWith(".dynamics.com") ||
    url.username ||
    url.password ||
    (url.pathname !== "/" && url.pathname !== "") ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      "Enter an HTTPS Dataverse organization URL such as https://org.crm.dynamics.com/."
    );
  }

  return `${url.origin}/`;
}

export function normalizeFlowInferenceUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("Enter a valid Power Automate HTTP trigger URL.");
  }

  if (
    url.protocol !== "https:" ||
    !url.hostname.toLowerCase().endsWith(".environment.api.powerplatform.com") ||
    !url.pathname.includes("/powerautomate/automations/direct/")
  ) {
    throw new Error("Enter a valid HTTPS Power Automate direct trigger URL.");
  }

  return url.toString();
}

export async function getAppSettings(): Promise<AppSettings | null> {
  const settings = await getSavedAppSettings();
  if (
    settings.tenantId &&
    settings.clientId &&
    settings.dataverseOrgUrl &&
    settings.flowInferenceUrl
  ) {
    return settings as AppSettings;
  }
  return null;
}

export async function getSavedAppSettings(): Promise<Partial<AppSettings>> {
  const result = await chrome.storage.local.get([STORAGE_KEY, LEGACY_ORG_URL_KEY]);
  const settings = result[STORAGE_KEY] as Partial<AppSettings> | undefined;
  return settings ?? {};
}

export async function saveAppSettings(
  tenantId: string,
  clientId: string,
  dataverseOrgUrl: string,
  flowInferenceUrl: string
): Promise<AppSettings> {
  const settings = {
    tenantId: normalizeGuid(tenantId, "Entra tenant ID"),
    clientId: normalizeGuid(clientId, "Entra application client ID"),
    dataverseOrgUrl: normalizeDataverseOrgUrl(dataverseOrgUrl),
    flowInferenceUrl: normalizeFlowInferenceUrl(flowInferenceUrl),
  };
  await chrome.storage.local.set({ [STORAGE_KEY]: settings });
  await chrome.storage.local.remove(LEGACY_ORG_URL_KEY);
  return settings;
}
