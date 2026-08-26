import React, { useEffect, useState } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import { getStoredAuth, signOut } from "../auth/authUtils";
import { getSavedAppSettings, saveAppSettings } from "../config/appSettings";

interface Props {
  onSettingsSaved: () => void;
  onSignOut: () => void;
}

export default function SettingsView({ onSettingsSaved, onSignOut }: Props) {
  const navigate = useNavigate();
  const [originalAuthConfig, setOriginalAuthConfig] = useState("");
  const [originalOrgUrl, setOriginalOrgUrl] = useState("");
  const [tenantId, setTenantId] = useState("");
  const [clientId, setClientId] = useState("");
  const [dataverseOrgUrl, setDataverseOrgUrl] = useState("");
  const [flowInferenceUrl, setFlowInferenceUrl] = useState("");
  const [signedIn, setSignedIn] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    Promise.all([getSavedAppSettings(), getStoredAuth()]).then(([settings, auth]) => {
      if (settings.dataverseOrgUrl) {
        const tenantId = settings.tenantId ?? "";
        const clientId = settings.clientId ?? "";
        setOriginalAuthConfig(tenantId && clientId ? `${tenantId}:${clientId}` : "");
        setOriginalOrgUrl(settings.dataverseOrgUrl);
        setTenantId(tenantId);
        setClientId(clientId);
        setDataverseOrgUrl(settings.dataverseOrgUrl);
        setFlowInferenceUrl(settings.flowInferenceUrl ?? "");
      }
      setSignedIn(Boolean(auth));
    });
  }, []);

  async function handleSave() {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const settings = await saveAppSettings(
        tenantId,
        clientId,
        dataverseOrgUrl,
        flowInferenceUrl
      );
      const orgChanged = Boolean(originalOrgUrl) && settings.dataverseOrgUrl !== originalOrgUrl;
      const authConfigChanged =
        Boolean(originalAuthConfig) &&
        `${settings.tenantId}:${settings.clientId}` !== originalAuthConfig;
      setOriginalAuthConfig(`${settings.tenantId}:${settings.clientId}`);
      setOriginalOrgUrl(settings.dataverseOrgUrl);
      setTenantId(settings.tenantId);
      setClientId(settings.clientId);
      setDataverseOrgUrl(settings.dataverseOrgUrl);
      setFlowInferenceUrl(settings.flowInferenceUrl);
      onSettingsSaved();

      if (!signedIn || orgChanged || authConfigChanged) {
        if (signedIn) {
          await signOut();
          await chrome.storage.local.remove("articlebriefing.selectedCart");
          onSignOut();
        }
        navigate("/login", { replace: true });
        return;
      }

      setSaved(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to save settings.");
    } finally {
      setSaving(false);
    }
  }

  const inputStyle: React.CSSProperties = {
    width: "100%",
    marginTop: 6,
    padding: "9px 10px",
    border: "1px solid #c8c6c4",
    borderRadius: 4,
    fontFamily: "inherit",
    fontSize: 13,
  };

  return (
    <div className="view">
      <div className="view-header">
        <h1>Settings</h1>
      </div>
      <div className="view-body">
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <label style={{ fontSize: 12, color: "#605e5c" }}>
            Entra tenant ID
            <input
              type="text"
              value={tenantId}
              onChange={(event) => setTenantId(event.target.value)}
              placeholder="00000000-0000-0000-0000-000000000000"
              disabled={saving}
              style={inputStyle}
            />
          </label>

          <label style={{ fontSize: 12, color: "#605e5c" }}>
            Entra application client ID
            <input
              type="text"
              value={clientId}
              onChange={(event) => setClientId(event.target.value)}
              placeholder="00000000-0000-0000-0000-000000000000"
              disabled={saving}
              style={inputStyle}
            />
          </label>

          <label style={{ fontSize: 12, color: "#605e5c" }}>
            Dataverse organization URL
            <input
              type="url"
              value={dataverseOrgUrl}
              onChange={(event) => setDataverseOrgUrl(event.target.value)}
              placeholder="https://org.crm.dynamics.com/"
              disabled={saving}
              style={inputStyle}
            />
          </label>

          <label style={{ fontSize: 12, color: "#605e5c" }}>
            Power Automate inference endpoint
            <textarea
              value={flowInferenceUrl}
              onChange={(event) => setFlowInferenceUrl(event.target.value)}
              placeholder="https://...environment.api.powerplatform.com/.../invoke?api-version=1"
              disabled={saving}
              rows={5}
              style={{ ...inputStyle, resize: "vertical" }}
            />
          </label>

          <p style={{ fontSize: 12, color: "#605e5c", lineHeight: 1.5 }}>
            Changing the Entra IDs or Dataverse organization requires signing in
            again. Changing only the Flow endpoint takes effect immediately.
          </p>

          {error && <p style={{ fontSize: 12, color: "#a4262c" }}>{error}</p>}
          {saved && <p style={{ fontSize: 12, color: "#107c10" }}>Settings saved.</p>}

          <button
            onClick={handleSave}
            disabled={
              saving ||
              !tenantId.trim() ||
              !clientId.trim() ||
              !dataverseOrgUrl.trim() ||
              !flowInferenceUrl.trim()
            }
            style={{
              padding: "10px 16px",
              border: "none",
              borderRadius: 4,
              background: "#0078d4",
              color: "#fff",
              cursor: saving ? "not-allowed" : "pointer",
              fontFamily: "inherit",
              fontSize: 13,
              opacity: saving ? 0.7 : 1,
            }}
          >
            {saving ? "Saving…" : "Save settings"}
          </button>
        </div>
      </div>

      {signedIn && (
        <nav className="nav">
          <NavLink to="/cart">🗂 Cart</NavLink>
          <NavLink to="/article">📄 Article</NavLink>
          <NavLink to="/settings" className={({ isActive }) => isActive ? "active" : ""}>
            ⚙ Settings
          </NavLink>
        </nav>
      )}
    </div>
  );
}
