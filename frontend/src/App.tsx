import React, { useEffect, useState } from "react";
import { HashRouter, Routes, Route, Navigate } from "react-router-dom";
import { getStoredAuth, type StoredAuth } from "./auth/authUtils";
import LoginView from "./views/LoginView";
import CartView from "./views/CartView";
import CartDetailView from "./views/CartDetailView";
import ArticleView from "./views/ArticleView";

export default function App() {
  // null = checking, false = not signed in, StoredAuth = signed in
  const [auth, setAuth] = useState<StoredAuth | null | false>(null);

  useEffect(() => {
    getStoredAuth().then((stored) => setAuth(stored ?? false));
  }, []);

  // Still checking storage — render nothing to avoid flash
  if (auth === null) return null;

  const initialRoute = auth ? "/article" : "/login";

  return (
    <HashRouter>
      <Routes>
        <Route path="/" element={<Navigate to={initialRoute} replace />} />
        <Route
          path="/login"
          element={<LoginView onSignIn={(a) => setAuth(a)} />}
        />
        <Route path="/cart" element={<CartView />} />
        <Route path="/cart/:cartId" element={<CartDetailView />} />
        <Route path="/article" element={<ArticleView />} />
      </Routes>
    </HashRouter>
  );
}
