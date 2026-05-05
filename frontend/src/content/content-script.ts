/**
 * Content script — runs in the context of the active page.
 *
 * Strategy:
 *  1. Use @mozilla/readability to distil the page down to its main article
 *     content, stripping ads, navigation, footers, and sidebars.
 *  2. Collect all <meta> tags (Open Graph, Twitter Card, schema.org, standard)
 *     plus raw JSON-LD structured data.
 *  3. Post the cleaned text + meta payload to the side panel for AI inference.
 *  4. SPA support via MutationObserver + pushState/replaceState interception.
 */

import { Readability } from "@mozilla/readability";
import type { ArticleContentMessage } from "../types/article";

// ── Meta tag collection ────────────────────────────────────────────────────

function collectMetaTags(): Record<string, string> {
  const tags: Record<string, string> = {};

  document.querySelectorAll("meta").forEach((el) => {
    const key = el.getAttribute("property") || el.getAttribute("name") || el.getAttribute("itemprop");
    const value = el.getAttribute("content");
    if (key && value) tags[key] = value;
  });

  const titleEl = document.querySelector("title");
  if (titleEl?.textContent) tags["_title"] = titleEl.textContent.trim();

  const canonical = document.querySelector<HTMLLinkElement>("link[rel='canonical']");
  if (canonical?.href) tags["_canonical"] = canonical.href;

  const schemas: object[] = [];
  document.querySelectorAll('script[type="application/ld+json"]').forEach((s) => {
    try { schemas.push(JSON.parse(s.textContent ?? "")); } catch { /* ignore */ }
  });
  if (schemas.length > 0) tags["_jsonLd"] = JSON.stringify(schemas);

  return tags;
}

// ── Extraction + send ──────────────────────────────────────────────────────

// Track the last URL we sent so DOM mutations on an already-extracted page
// don't re-trigger extraction (and downstream AI inference) repeatedly.
let _lastSentUrl: string | null = null;

/**
 * @param forced  When true (RE_EXTRACT request from side panel), always sends
 *                even if the URL hasn't changed — e.g. user toggled the panel.
 */
function extractAndSend(forced = false) {
  const docClone = document.cloneNode(true) as Document;
  const reader = new Readability(docClone, { charThreshold: 100 });
  const article = reader.parse();

  const metaTags = collectMetaTags();
  const MAX_CHARS = 12_000;

  // Plain text: used as fallback if AI body extraction fails
  const readableText = article
    ? (article.textContent ?? "").slice(0, MAX_CHARS)
    : document.body.innerText.slice(0, MAX_CHARS);

  // Readability HTML: sent to AI — retains class/tag structure so the model
  // can distinguish article paragraphs from video captions, reaction widgets, etc.
  // 40 KB is ample for any article and keeps token usage reasonable.
  const HTML_MAX = 40_000;
  const readableHtml = article ? (article.content ?? "").slice(0, HTML_MAX) : "";

  const readableTitle = article?.title || metaTags["og:title"] || metaTags["_title"] || document.title;
  const url = metaTags["og:url"] || metaTags["_canonical"] || location.href;

  // Deduplicate: skip if the side panel already received data for this URL,
  // unless the side panel explicitly asked for a fresh extraction.
  if (!forced && url === _lastSentUrl) return;
  _lastSentUrl = url;

  const message: ArticleContentMessage = {
    type: "ARTICLE_CONTENT",
    readableText,
    readableHtml,
    readableTitle,
    metaTags,
    url,
  };

  chrome.runtime.sendMessage(message, () => {
    if (chrome.runtime.lastError) { /* side panel not yet open — ignore */ }
  });
}

// ── SPA navigation detection ───────────────────────────────────────────────

// Debounce re-extraction to avoid firing on every intermediate DOM mutation.
let _debounceTimer: ReturnType<typeof setTimeout> | null = null;
function debouncedExtract(delayMs = 600) {
  if (_debounceTimer) clearTimeout(_debounceTimer);
  _debounceTimer = setTimeout(() => {
    _debounceTimer = null;
    extractAndSend();
  }, delayMs);
}

// Watch <head> for og:url or og:title meta content changes — the pattern used
// by ESPN and other SPA news sites when scrolling to a new article.
const headObserver = new MutationObserver(() => debouncedExtract());
headObserver.observe(document.head, {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ["content"],
});

// Also intercept pushState / replaceState for URL-driven SPA navigation.
const _origPushState = history.pushState.bind(history);
const _origReplaceState = history.replaceState.bind(history);
history.pushState = (...args) => { _origPushState(...args); debouncedExtract(); };
history.replaceState = (...args) => { _origReplaceState(...args); debouncedExtract(); };
window.addEventListener("popstate", () => debouncedExtract());

// ── Entry points ───────────────────────────────────────────────────────────

// Run on initial injection
extractAndSend();

// Re-run when the side panel explicitly requests a fresh extraction.
// Pass forced=true so we always re-send even if the URL hasn't changed
// (e.g. the user closed and re-opened the panel on the same page).
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "RE_EXTRACT") {
    extractAndSend(true);
  }
});
