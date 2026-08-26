import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { signIn, type StoredAuth } from "../auth/authUtils";
import { getAppSettings } from "../config/appSettings";

interface Props {
  onSignIn: (auth: StoredAuth) => void;
}

export default function LoginView({ onSignIn }: Props) {
  const navigate = useNavigate();
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [orgUrl, setOrgUrl] = useState("");

  React.useEffect(() => {
    getAppSettings().then((settings) => {
      if (settings) setOrgUrl(settings.dataverseOrgUrl);
      else navigate("/settings", { replace: true });
    });
  }, [navigate]);

  async function handleSignIn() {
    setSigningIn(true);
    setError(null);
    try {
      const auth = await signIn(orgUrl);
      onSignIn(auth);
      navigate("/article", { replace: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Sign-in failed. Please try again.");
      console.error("[ArticleBriefing] Sign-in error:", e);
    } finally {
      setSigningIn(false);
    }
  }

  return (
    <div className="view">
      <div className="view-header">
        <h1>Article Briefing</h1>
      </div>
      <div
        className="view-body"
        style={{ display: "flex", flexDirection: "column", justifyContent: "center", alignItems: "center", gap: 16 }}
      >
        <p style={{ fontSize: 14, color: "#605e5c", textAlign: "center" }}>
          Sign in with Microsoft to connect to your configured Dataverse environment
          and Power Automate flow.
        </p>
        <p style={{ fontSize: 12, color: "#605e5c", textAlign: "center", wordBreak: "break-all" }}>
          {orgUrl}
        </p>
        {error && (
          <p style={{ fontSize: 13, color: "#a4262c", textAlign: "center" }}>{error}</p>
        )}
        <button
          onClick={handleSignIn}
          disabled={signingIn || !orgUrl.trim()}
          style={{
            background: "#0078d4",
            color: "#fff",
            border: "none",
            borderRadius: 4,
            padding: "10px 24px",
            fontSize: 14,
            cursor: signingIn ? "not-allowed" : "pointer",
            fontFamily: "inherit",
            opacity: signingIn || !orgUrl.trim() ? 0.7 : 1,
          }}
        >
          {signingIn ? "Signing in…" : "Sign in with Microsoft"}
        </button>
        <button
          onClick={() => navigate("/settings")}
          disabled={signingIn}
          style={{
            border: "none",
            background: "none",
            color: "#0078d4",
            cursor: signingIn ? "not-allowed" : "pointer",
            fontFamily: "inherit",
            fontSize: 12,
          }}
        >
          Edit settings
        </button>
      </div>
    </div>
  );
}
