import React, { useEffect, useRef, useState } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import {
  addArticle,
  getCart,
  inferArticle,
  removeArticle,
} from "../dataverse/client";
import { useSelectedCart } from "../hooks/useSelectedCart";
import type { ArticleContentMessage, ArticleMetadata } from "../types/article";
import type { CartArticle } from "../types/cart";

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

function EditableField({
  label,
  value,
  onChange,
  disabled,
  required = false,
  multiline = false,
  type = "text",
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  required?: boolean;
  multiline?: boolean;
  type?: React.HTMLInputTypeAttribute;
}) {
  const style: React.CSSProperties = {
    width: "100%",
    padding: "7px 9px",
    border: "1px solid #c8c6c4",
    borderRadius: 4,
    background: disabled ? "#f3f2f1" : "#fff",
    color: "#323130",
    fontFamily: "inherit",
    fontSize: 13,
    lineHeight: 1.5,
  };

  return (
    <label style={{ display: "block", marginBottom: 14 }}>
      <span
        style={{
          display: "block",
          marginBottom: 4,
          color: "#a19f9d",
          fontSize: 11,
          letterSpacing: "0.5px",
          textTransform: "uppercase",
        }}
      >
        {label}{required ? " *" : ""}
      </span>
      {multiline ? (
        <textarea
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
          required={required}
          rows={10}
          style={{ ...style, resize: "vertical" }}
        />
      ) : (
        <input
          type={type}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
          required={required}
          style={style}
        />
      )}
    </label>
  );
}

async function fetchCartArticleByUrl(cartId: string, url: string): Promise<CartArticle | null> {
  const cart = await getCart(cartId);
  return cart.articles.find((article) => article.url === url) ?? null;
}

async function requestActiveTabExtraction(): Promise<void> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tabId = tabs[0]?.id;
  if (!tabId) throw new Error("No active tab found.");

  await new Promise<void>((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, { type: "RE_EXTRACT" }, () => {
      if (!chrome.runtime.lastError) {
        resolve();
        return;
      }

      chrome.scripting
        .executeScript({ target: { tabId }, files: ["content.js"] })
        .then(() => resolve())
        .catch(reject);
    });
  });
}

export default function ArticleView() {
  const navigate = useNavigate();
  const { selectedCart, loadingCart } = useSelectedCart();
  const [state, setState] = useState<ViewState>({ status: "extracting" });
  const [adding, setAdding] = useState(false);
  const [addSuccess, setAddSuccess] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [cartArticleId, setCartArticleId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // Stores the content-script message so it survives across re-renders
  const contentMsgRef = useRef<ArticleContentMessage | null>(null);
  // Tracks the page URL we've already processed to avoid duplicates
  const [pageUrl, setPageUrl] = useState<string | null>(null);
  const [extractionVersion, setExtractionVersion] = useState(0);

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

      let existing: CartArticle | null;
      try {
        existing = await fetchCartArticleByUrl(selectedCart.id, pageUrl);
      } catch (error) {
        if (!cancelled) setState({ status: "error", message: String(error) });
        return;
      }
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
  }, [loadingCart, selectedCart?.id, pageUrl, extractionVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleRefresh() {
    setRefreshing(true);
    setState({ status: "extracting" });
    try {
      await requestActiveTabExtraction();
    } catch (error) {
      setRefreshing(false);
      setState({ status: "error", message: String(error) });
    }
  }

  async function handleExtract() {
    const msg = contentMsgRef.current;
    if (!msg) return;
    await runInference(msg);
  }

  async function runInference(msg: ArticleContentMessage) {
    setState({ status: "inferring", url: msg.url });
    try {
      const content = msg.readableHtml
        ? msg.readableHtml
        : `${msg.readableTitle}\n\n${msg.readableText}`;

      const aiMeta = await inferArticle(content, msg.metaTags);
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
      setPageUrl(msg.url);
      setExtractionVersion((version) => version + 1);
      setRefreshing(false);
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    chrome.runtime.onMessage.addListener(onMessage as any);

    requestActiveTabExtraction().catch((error) => {
      setState({ status: "error", message: String(error) });
    });

    return () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      chrome.runtime.onMessage.removeListener(onMessage as any);
    };
  }, []);

  async function handleAddToCart() {
    if (!article) return;
    if (!article.title?.trim() || !article.url.trim()) {
      setAddError("Title and URL are required.");
      return;
    }
    if (!selectedCart) {
      navigate("/cart");
      return;
    }
    setAdding(true);
    setAddError(null);
    setAddSuccess(false);
    try {
      const updated = await addArticle(selectedCart.id, article);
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
      await removeArticle(selectedCart.id, cartArticleId);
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
  const articleFieldsDisabled = inCart || adding || isLoading;
  const canAddArticle = Boolean(article?.title?.trim() && article.url.trim());

  function updateArticleField(
    field: "title" | "author" | "source" | "publishDate" | "body" | "url",
    value: string
  ) {
    setAddError(null);
    setState((current) => {
      if (current.status !== "success" || inCart) return current;
      return {
        status: "success",
        data: {
          ...current.data,
          [field]: field === "url" ? value : value || null,
        },
      };
    });
  }

  return (
    <div className="view">
      <div className="view-header">
        <h1>Current Article</h1>
        <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8 }}>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            title="Re-read the current page"
            aria-label="Re-read the current page"
            style={{
              width: 26,
              height: 26,
              border: "none",
              borderRadius: 4,
              background: "transparent",
              color: "#0078d4",
              cursor: refreshing ? "wait" : "pointer",
              fontFamily: "inherit",
              fontSize: 18,
              lineHeight: 1,
              opacity: refreshing ? 0.5 : 1,
            }}
          >
            ↻
          </button>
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

        {article ? (
          <>
            <EditableField
              label="Title"
              value={article.title ?? ""}
              onChange={(value) => updateArticleField("title", value)}
              disabled={articleFieldsDisabled}
              required
            />
            <EditableField
              label="Author"
              value={article.author ?? ""}
              onChange={(value) => updateArticleField("author", value)}
              disabled={articleFieldsDisabled}
            />
            <EditableField
              label="Source"
              value={article.source ?? ""}
              onChange={(value) => updateArticleField("source", value)}
              disabled={articleFieldsDisabled}
            />
            <EditableField
              label="Date"
              value={article.publishDate ?? ""}
              onChange={(value) => updateArticleField("publishDate", value)}
              disabled={articleFieldsDisabled}
            />
            <EditableField
              label="URL"
              value={article.url}
              onChange={(value) => updateArticleField("url", value)}
              disabled={articleFieldsDisabled}
              required
              type="url"
            />
            <EditableField
              label="Article"
              value={article.body ?? ""}
              onChange={(value) => updateArticleField("body", value)}
              disabled={articleFieldsDisabled}
              multiline
            />
          </>
        ) : (
          <>
            <MetaField label="Title" value={isReady ? state.readableTitle : null} />
            <MetaField label="Author" value={null} />
            <MetaField label="Source" value={null} />
            <MetaField label="Date" value={null} />
            <MetaField label="URL" value={isReady ? state.url : null} />
          </>
        )}

        {/* Ready-state prompt */}
        {isReady && (
          <p style={{ fontSize: 13, color: "#605e5c", marginTop: 8, textAlign: "center" }}>
            Click <strong>Extract Article</strong> below to analyze this page.
          </p>
        )}

        {/* Full article body loading state */}
        {!isReady && !article && (
          <div style={{ marginTop: 8 }}>
            <p style={{ fontSize: 11, color: "#a19f9d", marginBottom: 6, textTransform: "uppercase", letterSpacing: "0.5px" }}>Article</p>
            <div className="skeleton-block" />
            <div className="skeleton-block" />
            <div className="skeleton-block short" />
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
          disabled={
            (!article && !isReady) ||
            Boolean(article && !inCart && !canAddArticle) ||
            adding ||
            isLoading
          }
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
            cursor:
              (article || isReady) &&
              (isReady || inCart || canAddArticle) &&
              !adding &&
              !isLoading
                ? "pointer"
                : "not-allowed",
            fontFamily: "inherit",
            opacity:
              (article || isReady) &&
              (isReady || inCart || canAddArticle) &&
              !adding &&
              !isLoading
                ? 1
                : 0.6,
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
        <NavLink to="/settings">⚙ Settings</NavLink>
      </nav>
    </div>
  );
}
