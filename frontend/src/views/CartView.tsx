import React, { useEffect, useState } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import { getStoredAuth } from "../auth/authUtils";
import { useSelectedCart } from "../hooks/useSelectedCart";
import type { Cart } from "../types/cart";

import { BACKEND_BASE } from "../config";

type CartSummary = Pick<Cart, "id" | "name" | "createdBy" | "createdAt" | "articles">;

export default function CartView() {
  const navigate = useNavigate();
  const { selectedCart, setSelectedCart } = useSelectedCart();
  const [carts, setCarts] = useState<CartSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);

  async function authHeaders() {
    const auth = await getStoredAuth();
    const h: Record<string, string> = { "Content-Type": "application/json" };
    if (auth) h["Authorization"] = `Bearer ${auth.accessToken}`;
    return h;
  }

  async function loadCarts() {
    setLoading(true);
    setError(null);
    try {
      const resp = await fetch(`${BACKEND_BASE}/carts`, { headers: await authHeaders() });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      setCarts(await resp.json());
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { loadCarts(); }, []);

  async function createCart() {
    if (!newName.trim()) return;
    setCreating(true);
    setError(null);
    try {
      const resp = await fetch(`${BACKEND_BASE}/carts`, {
        method: "POST",
        headers: await authHeaders(),
        body: JSON.stringify({ name: newName.trim() }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const cart: Cart = await resp.json();
      setSelectedCart({ id: cart.id, name: cart.name });
      setNewName("");
      navigate("/article");
    } catch (e) {
      setError(String(e));
    } finally {
      setCreating(false);
    }
  }

  function selectCart(cart: CartSummary) {
    setSelectedCart({ id: cart.id, name: cart.name });
    navigate("/article");
  }

  return (
    <div className="view">
      <div className="view-header">
        <h1>Carts</h1>
      </div>

      <div className="view-body">
        {/* New cart */}
        <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && createCart()}
            placeholder="New cart name…"
            style={{
              flex: 1, padding: "7px 10px", fontSize: 13,
              border: "1px solid #c8c6c4", borderRadius: 4,
              fontFamily: "inherit", outline: "none",
            }}
          />
          <button
            onClick={createCart}
            disabled={creating || !newName.trim()}
            style={{
              padding: "7px 14px", background: "#0078d4", color: "#fff",
              border: "none", borderRadius: 4, fontSize: 13,
              fontFamily: "inherit", cursor: "pointer",
              opacity: creating || !newName.trim() ? 0.6 : 1,
            }}
          >
            {creating ? "…" : "Create"}
          </button>
        </div>

        {error && (
          <p style={{ color: "#a4262c", fontSize: 13, marginBottom: 12 }}>{error}</p>
        )}

        {loading ? (
          [1, 2, 3].map((i) => (
            <div key={i} style={{ background: "#fff", borderRadius: 6, padding: 12, marginBottom: 10, boxShadow: "0 1px 3px rgba(0,0,0,0.08)" }}>
              <div className="skeleton-block" />
              <div className="skeleton-block short" />
            </div>
          ))
        ) : carts.length === 0 ? (
          <p style={{ fontSize: 13, color: "#a19f9d", textAlign: "center", marginTop: 32 }}>
            No carts yet. Create one above.
          </p>
        ) : (
          carts.map((cart) => (
            <div
              key={cart.id}
              onClick={() => selectCart(cart)}
              style={{
                background: "#fff", borderRadius: 6, padding: "10px 14px",
                marginBottom: 10, boxShadow: "0 1px 3px rgba(0,0,0,0.08)",
                cursor: "pointer",
                border: selectedCart?.id === cart.id ? "2px solid #0078d4" : "2px solid transparent",
                display: "flex", justifyContent: "space-between", alignItems: "center",
              }}
            >
              <div>
                <p style={{ fontSize: 14, fontWeight: 600, color: "#323130" }}>{cart.name}</p>
                <p style={{ fontSize: 11, color: "#a19f9d", marginTop: 2 }}>
                  {cart.articles?.length ?? 0} article{(cart.articles?.length ?? 0) !== 1 ? "s" : ""}
                  {" · "}{new Date(cart.createdAt).toLocaleDateString()}
                  {cart.createdBy ? ` · by ${cart.createdBy}` : ""}
                </p>
              </div>
              <button
                onClick={(e) => { e.stopPropagation(); navigate(`/cart/${cart.id}`); }}
                style={{
                  background: "none", border: "1px solid #c8c6c4", borderRadius: 4,
                  padding: "4px 10px", fontSize: 12, cursor: "pointer",
                  color: "#605e5c", fontFamily: "inherit",
                }}
              >
                Edit
              </button>
            </div>
          ))
        )}
      </div>

      <nav className="nav">
        <NavLink to="/cart" className={({ isActive }) => isActive ? "active" : ""}>🗂 Cart</NavLink>
        <NavLink to="/article" className={({ isActive }) => isActive ? "active" : ""}>📄 Article</NavLink>
      </nav>
    </div>
  );
}
