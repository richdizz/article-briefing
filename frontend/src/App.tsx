import React, { useEffect, useState } from "react";
import { HashRouter, Routes, Route, Navigate } from "react-router-dom";
import { getStoredAuth, type StoredAuth } from "./auth/authUtils";
import { getAppSettings } from "./config/appSettings";
import LoginView from "./views/LoginView";
import CartView from "./views/CartView";
import CartDetailView from "./views/CartDetailView";
import ArticleView from "./views/ArticleView";
import SettingsView from "./views/SettingsView";

export default function App() {
  // null = checking, false = not signed in, StoredAuth = signed in
  const [auth, setAuth] = useState<StoredAuth | null | false>(null);
  const [hasSettings, setHasSettings] = useState<boolean | null>(null);

  useEffect(() => {
    Promise.all([getStoredAuth(), getAppSettings()]).then(([stored, settings]) => {
      setAuth(stored ?? false);
      setHasSettings(Boolean(settings));
    });
  }, []);

  // Still checking storage — render nothing to avoid flash
  if (auth === null || hasSettings === null) return null;

  const initialRoute = !hasSettings ? "/settings" : auth ? "/article" : "/login";

  return (
    <HashRouter>
      <Routes>
        <Route path="/" element={<Navigate to={initialRoute} replace />} />
        <Route
          path="/login"
          element={<LoginView onSignIn={(a) => setAuth(a)} />}
        />
        <Route
          path="/settings"
          element={
            <SettingsView
              onSettingsSaved={() => setHasSettings(true)}
              onSignOut={() => setAuth(false)}
            />
          }
        />
        <Route path="/cart" element={<CartView />} />
        <Route path="/cart/:cartId" element={<CartDetailView />} />
        <Route path="/article" element={<ArticleView />} />
      </Routes>
    </HashRouter>
  );
}
