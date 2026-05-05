export interface ArticleMetadata {
  source: string | null;
  title: string | null;
  author: string | null;
  publishDate: string | null;
  /** Article body extracted by AI from Readability HTML */
  body: string | null;
  /** URL of the article page */
  url: string;
}

/** Sent from content script → side panel */
export interface ArticleContentMessage {
  type: "ARTICLE_CONTENT";
  /** Plain text fallback (article.textContent) */
  readableText: string;
  /** Readability-cleaned HTML — sent to AI for body + metadata extraction */
  readableHtml: string;
  readableTitle: string;
  /** All meta properties from the page head + raw _jsonLd */
  metaTags: Record<string, string>;
  url: string;
}
