import React, { useEffect, useRef, useState } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import { getStoredAuth } from "../auth/authUtils";
import { useSelectedCart } from "../hooks/useSelectedCart";
import type { ArticleContentMessage, ArticleMetadata } from "../types/article";
import type { Cart, CartArticle } from "../types/cart";

import { BACKEND_BASE } from "../config";
const BACKEND_URL = `${BACKEND_BASE}/article`;

type ViewState =
  | { status: "extracting" }
  | { status: "ready"; readableTitle: string; url: string }
  | { status: "inferring"; url: string }
  | { status: "success"; data: ArticleMetadata }
  | { status: "error"; message: string };

function MetaField({ label, value }: { label: string; value: string | null }) {
  return (
    <div style={{ marginBottom: 14 }}>
      <p style={{ fontSize: 11, color: "#a19f9d", marginBottom: 4, textTransform: "uppercase", letterSpacing: "0.5px" }}>
        {label}
      </p>
      {value ? (
        <p style={{ fontSize: 13, color: "#323130" }}>{value}</p>
      ) : (
        <div className="skeleton-block short" />
      )}
    </div>
  );
}

async function fetchCartArticleByUrl(cartId: string, url: string): Promise<CartArticle | null> {
  try {
    const auth = await getStoredAuth();
    const headers: Record<string, string> = {};
    if (auth) headers["Authorization"] = `Bearer ${auth.accessToken}`;
    const resp = await fetch(`${BACKEND_BASE}/carts/${cartId}`, { headers });
    if (!resp.ok) return null;
    const cart: Cart = await resp.json();
    return cart.articles.find((a) => a.url === url) ?? null;
  } catch {
    return null;
  }
}

export default function ArticleView() {
  const navigate = useNavigate();
  const { selectedCart, loadingCart } = useSelectedCart();
  const [state, setState] = useState<ViewState>({ status: "extracting" });
  const [adding, setAdding] = useState(false);
  const [addSuccess, setAddSuccess] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [cartArticleId, setCartArticleId] = useState<string | null>(null);

  // Stores the content-script message so it survives across re-renders
  const contentMsgRef = useRef<ArticleContentMessage | null>(null);
  // Tracks the page URL we've already processed to avoid duplicates
  const [pageUrl, setPageUrl] = useState<string | null>(null);

  // ── If no active cart after loading, redirect to cart selection ──
  useEffect(() => {
    if (!loadingCart && !selectedCart) {
      navigate("/cart");
    }
  }, [loadingCart, selectedCart, navigate]);

  // ── Check URL against cart whenever we have all three: cart, url, msg ──
  useEffect(() => {
    if (loadingCart || !pageUrl || !selectedCart) return;

    let cancelled = false;
    (async () => {
      setState({ status: "extracting" });
      setCartArticleId(null);

      const existing = await fetchCartArticleByUrl(selectedCart.id, pageUrl);
      if (cancelled) return;

      if (existing) {
        setCartArticleId(existing.id);
        setState({
          status: "success",
          data: {
            title: existing.title,
            author: existing.author,
            source: existing.source,
            publishDate: existing.publishDate,
            body: existing.body,
            url: existing.url,
          },
        });
      } else {
        setCartArticleId(null);
        const msg = contentMsgRef.current;
        if (msg) setState({ status: "ready", readableTitle: msg.readableTitle, url: msg.url });
      }
    })();

    return () => { cancelled = true; };
  }, [loadingCart, selectedCart?.id, pageUrl]); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleExtract() {
    const msg = contentMsgRef.current;
    if (!msg) return;
    await runInference(msg);
  }

  async function runInference(msg: ArticleContentMessage) {
    setState({ status: "inferring", url: msg.url });
    try {
      const auth = await getStoredAuth();
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (auth) headers["Authorization"] = `Bearer ${auth.accessToken}`;

      const content = msg.readableHtml
        ? msg.readableHtml
        : `${msg.readableTitle}\n\n${msg.readableText}`;

      const resp = await fetch(BACKEND_URL, {
        method: "POST",
        headers,
        body: JSON.stringify({ content, metaTags: msg.metaTags }),
      });

      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.error ?? `HTTP ${resp.status}`);
      }

      const aiMeta = await resp.json();
      setState({
        status: "success",
        data: {
          ...aiMeta,
          body: aiMeta.body || msg.readableText,
          url: msg.url,
        },
      });
    } catch (e) {
      setState({ status: "error", message: String(e) });
    }
  }

  // ── On mount: register listener and kick off content-script extraction ──
  useEffect(() => {
    function onMessage(msg: ArticleContentMessage) {
      if (msg?.type !== "ARTICLE_CONTENT") return;
      contentMsgRef.current = msg;
      // Setting pageUrl triggers the URL-check effect above
      setPageUrl(msg.url);
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    chrome.runtime.onMessage.addListener(onMessage as any);

    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tabId = tabs[0]?.id;
      if (!tabId) {
        setState({ status: "error", message: "No active tab found." });
        return;
      }
      chrome.tabs.sendMessage(tabId, { type: "RE_EXTRACT" }, () => {
        if (chrome.runtime.lastError) {
          chrome.scripting
            .executeScript({ target: { tabId }, files: ["content.js"] })
            .catch((err) => setState({ status: "error", message: String(err) }));
        }
      });
    });

    return () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      chrome.runtime.onMessage.removeListener(onMessage as any);
    };
  }, []);

  async function handleAddToCart() {
    if (!article) return;
    if (!selectedCart) {
      navigate("/cart");
      return;
    }
    setAdding(true);
    setAddError(null);
    setAddSuccess(false);
    try {
      const auth = await getStoredAuth();
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (auth) headers["Authorization"] = `Bearer ${auth.accessToken}`;
      const resp = await fetch(`${BACKEND_BASE}/carts/${selectedCart.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          op: "add_article",
          article: {
            title: article.title,
            author: article.author,
            source: article.source,
            publishDate: article.publishDate,
            body: article.body,
            url: article.url,
          },
        }),
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.error ?? `HTTP ${resp.status}`);
      }
      const updated: Cart = await resp.json();
      const added = updated.articles.find((a) => a.url === article.url);
      setCartArticleId(added?.id ?? null);
      setAddSuccess(true);
      setTimeout(() => setAddSuccess(false), 3000);
    } catch (e) {
      setAddError(String(e));
    } finally {
      setAdding(false);
    }
  }

  async function handleRemoveFromCart() {
    if (!cartArticleId || !selectedCart) return;
    setAdding(true);
    setAddError(null);
    try {
      const auth = await getStoredAuth();
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (auth) headers["Authorization"] = `Bearer ${auth.accessToken}`;
      const resp = await fetch(`${BACKEND_BASE}/carts/${selectedCart.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ op: "remove_article", articleId: cartArticleId }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      setCartArticleId(null);
      // Reset to ready state so user sees Extract button
      const msg = contentMsgRef.current;
      if (msg) setState({ status: "ready", readableTitle: msg.readableTitle, url: msg.url });
    } catch (e) {
      setAddError(String(e));
    } finally {
      setAdding(false);
    }
  }

  const isLoading = state.status === "extracting" || state.status === "inferring";
  const article = state.status === "success" ? state.data : null;
  const isReady = state.status === "ready";
  const inCart = cartArticleId !== null;

  return (
    <div className="view">
      <div className="view-header">
        <h1>Current Article</h1>
        <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8 }}>
          {selectedCart && (
            <span
              onClick={() => navigate("/cart")}
              title="Change cart"
              style={{
                fontSize: 11, color: "#0078d4", cursor: "pointer",
                background: "#e3f2fd", padding: "2px 8px", borderRadius: 10,
                whiteSpace: "nowrap", maxWidth: 120, overflow: "hidden", textOverflow: "ellipsis",
              }}
            >
              🗂 {selectedCart.name}
            </span>
          )}
        </div>
      </div>

      <div className="view-body">
        {state.status === "error" && (
          <p style={{ fontSize: 13, color: "#a4262c", marginBottom: 12 }}>{state.message}</p>
        )}

        <MetaField label="Title" value={article?.title ?? (isReady ? state.readableTitle : null)} />
        <MetaField label="Author" value={article?.author ?? null} />
        <MetaField label="Source" value={article?.source ?? null} />
        <MetaField label="Date" value={article?.publishDate ?? null} />

        {/* URL */}
        <div style={{ marginBottom: 14 }}>
          <p style={{ fontSize: 11, color: "#a19f9d", marginBottom: 4, textTransform: "uppercase", letterSpacing: "0.5px" }}>URL</p>
          {(article?.url || isReady) ? (
            <a
              href={article?.url ?? (state as { url: string }).url}
              target="_blank"
              rel="noopener noreferrer"
              style={{ fontSize: 12, color: "#0078d4", wordBreak: "break-all" }}
            >
              {article?.url ?? (state as { url: string }).url}
            </a>
          ) : (
            <div className="skeleton-block" />
          )}
        </div>

        {/* Ready-state prompt */}
        {isReady && (
          <p style={{ fontSize: 13, color: "#605e5c", marginTop: 8, textAlign: "center" }}>
            Click <strong>Extract Article</strong> below to analyze this page.
          </p>
        )}

        {/* Full article body */}
        {!isReady && (
          <div style={{ marginTop: 8 }}>
            <p style={{ fontSize: 11, color: "#a19f9d", marginBottom: 6, textTransform: "uppercase", letterSpacing: "0.5px" }}>Article</p>
            {article?.body ? (
              <p style={{ fontSize: 13, color: "#323130", lineHeight: 1.6, whiteSpace: "pre-wrap" }}>{article.body}</p>
            ) : (
              <>
                <div className="skeleton-block" />
                <div className="skeleton-block" />
                <div className="skeleton-block short" />
              </>
            )}
          </div>
        )}
      </div>

      <div style={{ padding: "12px 16px", borderTop: "1px solid #edebe9", background: "#fff" }}>
        {addError && (
          <p style={{ fontSize: 12, color: "#a4262c", marginBottom: 8 }}>{addError}</p>
        )}
        {addSuccess && (
          <p style={{ fontSize: 12, color: "#107c10", marginBottom: 8 }}>✓ Added to "{selectedCart?.name}"</p>
        )}
        <button
          disabled={(!article && !isReady) || adding || isLoading}
          onClick={
            isReady
              ? handleExtract
              : inCart
                ? handleRemoveFromCart
                : handleAddToCart
          }
          style={{
            width: "100%",
            background: isReady
              ? "#0078d4"
              : !selectedCart
                ? "#edebe9"
                : inCart
                  ? "#a4262c"
                  : "#0078d4",
            color: isReady || selectedCart ? "#fff" : "#605e5c",
            border: "none",
            borderRadius: 4,
            padding: "10px 0",
            fontSize: 14,
            cursor: (article || isReady) && !adding && !isLoading ? "pointer" : "not-allowed",
            fontFamily: "inherit",
            opacity: (article || isReady) && !adding && !isLoading ? 1 : 0.6,
          }}
        >
          {adding
            ? (inCart ? "Removing…" : "Adding…")
            : isLoading
              ? (state.status === "extracting" ? "Extracting…" : "Analyzing…")
              : isReady
                ? "Extract Article"
                : !selectedCart
                  ? "Select a Cart First"
                  : inCart
                    ? `Remove from "${selectedCart.name}"`
                    : `Add to "${selectedCart.name}"`}
        </button>
      </div>

      <nav className="nav">
        <NavLink
          to={selectedCart ? `/cart/${selectedCart.id}` : "/cart"}
          className={({ isActive }) => isActive ? "active" : ""}
        >
          🗂 Cart
        </NavLink>
        <NavLink to="/article" className={({ isActive }) => isActive ? "active" : ""}>
          📄 Article
        </NavLink>
      </nav>
    </div>
  );
}
