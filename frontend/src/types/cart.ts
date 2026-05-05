export interface CartArticle {
  id: string;
  title: string | null;
  author: string | null;
  source: string | null;
  publishDate: string | null;
  body: string | null;
  url: string;
  addedAt: string;
  addedBy: string;
}

export interface Cart {
  id: string;
  userId: string;
  createdBy?: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  articles: CartArticle[];
}

/** Minimal reference persisted in chrome.storage.local for the selected cart */
export interface CartRef {
  id: string;
  name: string;
}
