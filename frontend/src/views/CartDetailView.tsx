import React, { useEffect, useRef, useState } from "react";
import { NavLink, useParams, useNavigate } from "react-router-dom";
import { getStoredAuth } from "../auth/authUtils";
import { useSelectedCart } from "../hooks/useSelectedCart";
import type { Cart } from "../types/cart";

import { BACKEND_BASE } from "../config";

export default function CartDetailView() {
  const { cartId } = useParams<{ cartId: string }>();
  const navigate = useNavigate();
  const { selectedCart, setSelectedCart } = useSelectedCart();

  const [cart, setCart] = useState<Cart | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [editingName, setEditingName] = useState(false);
  const [nameInput, setNameInput] = useState("");
  const [saving, setSaving] = useState(false);

  const [confirmDelete, setConfirmDelete] = useState(false);

  // Drag-and-drop reorder state
  const dragItem = useRef<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  async function authHeaders() {
    const auth = await getStoredAuth();
    const h: Record<string, string> = { "Content-Type": "application/json" };
    if (auth) h["Authorization"] = `Bearer ${auth.accessToken}`;
    return h;
  }

  async function loadCart() {
    setLoading(true);
    setError(null);
    try {
      const resp = await fetch(`${BACKEND_BASE}/carts/${cartId}`, { headers: await authHeaders() });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data: Cart = await resp.json();
      setCart(data);
      setNameInput(data.name);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { loadCart(); }, [cartId]);

  async function patch(body: object): Promise<Cart> {
    const resp = await fetch(`${BACKEND_BASE}/carts/${cartId}`, {
      method: "PATCH",
      headers: await authHeaders(),
      body: JSON.stringify(body),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return resp.json();
  }

  async function saveName() {
    if (!nameInput.trim() || nameInput === cart?.name) {
      setEditingName(false);
      return;
    }
    setSaving(true);
    try {
      const updated = await patch({ op: "rename", name: nameInput.trim() });
      setCart(updated);
      if (selectedCart?.id === cartId) setSelectedCart({ id: updated.id, name: updated.name });
      setEditingName(false);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  async function removeArticle(articleId: string) {
    try {
      const updated = await patch({ op: "remove_article", articleId });
      setCart(updated);
    } catch (e) {
      setError(String(e));
    }
  }

  function handleDragStart(idx: number) {
    dragItem.current = idx;
  }

  function handleDragOver(e: React.DragEvent, idx: number) {
    e.preventDefault();
    if (dragOverIndex !== idx) setDragOverIndex(idx);
  }

  function handleDragLeave() {
    setDragOverIndex(null);
  }

  async function handleDrop(toIdx: number) {
    setDragOverIndex(null);
    const fromIdx = dragItem.current;
    dragItem.current = null;
    if (fromIdx === null || fromIdx === toIdx || !cart) return;

    const ids = cart.articles.map((a) => a.id);
    const [moved] = ids.splice(fromIdx, 1);
    ids.splice(toIdx, 0, moved);

    // Optimistic update
    const reordered = ids.map((id) => cart.articles.find((a) => a.id === id)!);
    setCart({ ...cart, articles: reordered });

    try {
      const updated = await patch({ op: "reorder", articleIds: ids });
      setCart(updated);
    } catch (e) {
      setError(String(e));
      loadCart(); // rollback
    }
  }

  async function deleteCart() {
    try {
      await fetch(`${BACKEND_BASE}/carts/${cartId}`, {
        method: "DELETE",
        headers: await authHeaders(),
      });
      if (selectedCart?.id === cartId) setSelectedCart(null);
      navigate("/cart");
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <div className="view">
      <div className="view-header">
        <button
          onClick={() => navigate("/cart")}
          style={{ background: "none", border: "none", cursor: "pointer", fontSize: 18, padding: 0, lineHeight: 1, color: "#605e5c" }}
        >
          ←
        </button>

        {editingName ? (
          <input
            autoFocus
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") saveName(); if (e.key === "Escape") setEditingName(false); }}
            onBlur={saveName}
            disabled={saving}
            style={{
              flex: 1, fontSize: 15, fontWeight: 600, border: "none",
              borderBottom: "2px solid #0078d4", outline: "none",
              fontFamily: "inherit", background: "transparent", color: "#0078d4",
            }}
          />
        ) : (
          <h1
            onClick={() => setEditingName(true)}
            title="Click to rename"
            style={{ flex: 1, cursor: "text" }}
          >
            {loading ? "…" : (cart?.name ?? "")}
          </h1>
        )}
      </div>

      <div className="view-body">
        {error && (
          <p style={{ fontSize: 13, color: "#a4262c", marginBottom: 12 }}>{error}</p>
        )}

        {loading ? (
          [1, 2, 3].map((i) => (
            <div key={i} style={{ background: "#fff", borderRadius: 6, padding: 12, marginBottom: 10, boxShadow: "0 1px 3px rgba(0,0,0,0.08)" }}>
              <div className="skeleton-block" />
              <div className="skeleton-block short" />
            </div>
          ))
        ) : cart?.articles.length === 0 ? (
          <p style={{ fontSize: 13, color: "#a19f9d", textAlign: "center", marginTop: 32 }}>
            No articles in this cart yet.
          </p>
        ) : (
          cart?.articles.map((article, idx) => (
            <div
              key={article.id}
              draggable
              onDragStart={() => handleDragStart(idx)}
              onDragOver={(e) => handleDragOver(e, idx)}
              onDragLeave={handleDragLeave}
              onDrop={() => handleDrop(idx)}
              style={{
                background: "#fff", borderRadius: 6, padding: "10px 12px",
                marginBottom: 10, boxShadow: "0 1px 3px rgba(0,0,0,0.08)",
                display: "flex", gap: 8, alignItems: "flex-start",
                border: dragOverIndex === idx ? "2px solid #0078d4" : "2px solid transparent",
                cursor: "grab",
              }}
            >
              {/* Drag handle */}
              <span style={{ color: "#c8c6c4", fontSize: 16, flexShrink: 0, paddingTop: 1, userSelect: "none" }}>⠿</span>

              {/* Article info */}
              <div style={{ flex: 1, minWidth: 0 }}>
                <p style={{
                  fontSize: 13, fontWeight: 600, color: "#323130",
                  marginBottom: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                }}>
                  {article.title ?? "Untitled"}
                </p>
                <p style={{ fontSize: 11, color: "#a19f9d" }}>
                  {[
                    article.source,
                    article.author,
                    article.publishDate ? new Date(article.publishDate).toLocaleDateString() : null,
                  ].filter(Boolean).join(" · ")}
                </p>
                <p style={{ fontSize: 11, color: "#c8c6c4", marginTop: 1 }}>
                  Added by {article.addedBy || "unknown"}{" "}
                  {article.addedAt ? `· ${new Date(article.addedAt).toLocaleString()}` : ""}
                </p>
              </div>

              {/* Remove */}
              <button
                onClick={() => removeArticle(article.id)}
                title="Remove"
                style={{ background: "none", border: "none", cursor: "pointer", fontSize: 16, color: "#a19f9d", padding: 0, flexShrink: 0, lineHeight: 1 }}
              >
                ✕
              </button>
            </div>
          ))
        )}

        {/* Delete cart */}
        {!loading && (
          <div style={{ marginTop: 20 }}>
            {confirmDelete ? (
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  onClick={deleteCart}
                  style={{
                    flex: 1, background: "#a4262c", color: "#fff", border: "none",
                    borderRadius: 4, padding: "8px 0", fontSize: 13,
                    cursor: "pointer", fontFamily: "inherit",
                  }}
                >
                  Yes, delete
                </button>
                <button
                  onClick={() => setConfirmDelete(false)}
                  style={{
                    flex: 1, background: "none", border: "1px solid #c8c6c4",
                    borderRadius: 4, padding: "8px 0", fontSize: 13,
                    cursor: "pointer", fontFamily: "inherit", color: "#323130",
                  }}
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                onClick={() => setConfirmDelete(true)}
                style={{
                  width: "100%", background: "none", border: "1px solid #a4262c",
                  borderRadius: 4, padding: "8px 0", fontSize: 13,
                  color: "#a4262c", cursor: "pointer", fontFamily: "inherit",
                }}
              >
                Delete Cart
              </button>
            )}
          </div>
        )}
      </div>

      <nav className="nav">
        <NavLink to="/cart" className={({ isActive }) => isActive ? "active" : ""}>🗂 Cart</NavLink>
        <NavLink to="/article" className={({ isActive }) => isActive ? "active" : ""}>📄 Article</NavLink>
      </nav>
    </div>
  );
}
