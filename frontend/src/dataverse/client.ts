import { getFlowAccessToken, getStoredAuth } from "../auth/authUtils";
import { getAppSettings } from "../config/appSettings";
import {
  ARTICLE_BUNDLE_ENTITY_SET,
  ARTICLE_ENTITY_SET,
  DATAVERSE_API_VERSION,
} from "../config";
import type { ArticleMetadata } from "../types/article";
import type { Cart, CartArticle } from "../types/cart";

interface DataverseBundle {
  octo_articlebundleid: string;
  octo_name: string;
  createdon: string;
  modifiedon: string;
  _createdby_value?: string;
  "_createdby_value@OData.Community.Display.V1.FormattedValue"?: string;
}

interface DataverseArticle {
  octo_articleid: string;
  octo_name: string | null;
  octo_author: string | null;
  octo_source: string | null;
  octo_publishdate: string | null;
  octo_body: string | null;
  octo_url: string;
  octo_sortorder: number | null;
  createdon: string;
  _createdby_value?: string;
  "_createdby_value@OData.Community.Display.V1.FormattedValue"?: string;
}

interface DataverseCollection<T> {
  value: T[];
}

interface DataverseError {
  error?: {
    message?: string;
  };
}

interface FlowInferenceEnvelope {
  success: boolean;
  value: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nullableString(
  value: Record<string, unknown>,
  field: string
): string | null {
  return typeof value[field] === "string" ? value[field] : null;
}

function apiUrl(orgUrl: string, path: string): string {
  return `${orgUrl}api/data/${DATAVERSE_API_VERSION}/${path}`;
}

async function dataverseRequest<T>(
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const auth = await getStoredAuth();
  if (!auth) {
    throw new Error("Your Dataverse session has expired. Sign in again.");
  }

  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  headers.set("Authorization", "Bearer".concat(" ", auth.accessToken));
  headers.set("OData-MaxVersion", "4.0");
  headers.set("OData-Version", "4.0");
  if (!headers.has("Prefer")) {
    headers.set(
      "Prefer",
      'odata.include-annotations="OData.Community.Display.V1.FormattedValue"'
    );
  }
  if (init.body) headers.set("Content-Type", "application/json");

  const response = await fetch(apiUrl(auth.orgUrl, path), { ...init, headers });
  if (!response.ok) {
    let message = `Dataverse request failed (HTTP ${response.status}).`;
    try {
      const body = (await response.json()) as DataverseError;
      if (body.error?.message) message = body.error.message;
    } catch {
      // Dataverse may return an empty or non-JSON error response.
    }
    throw new Error(message);
  }

  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

function createdBy(row: DataverseBundle | DataverseArticle): string {
  return (
    row["_createdby_value@OData.Community.Display.V1.FormattedValue"] ??
    row._createdby_value ??
    ""
  );
}

function mapArticle(row: DataverseArticle): CartArticle {
  return {
    id: row.octo_articleid,
    title: row.octo_name,
    author: row.octo_author,
    source: row.octo_source,
    publishDate: row.octo_publishdate,
    body: row.octo_body,
    url: row.octo_url,
    addedAt: row.createdon,
    addedBy: createdBy(row),
  };
}

function mapBundle(row: DataverseBundle, articles: CartArticle[] = []): Cart {
  return {
    id: row.octo_articlebundleid,
    userId: row._createdby_value ?? "",
    createdBy: createdBy(row),
    name: row.octo_name,
    createdAt: row.createdon,
    updatedAt: row.modifiedon,
    articles,
  };
}

const bundleSelect =
  "$select=octo_articlebundleid,octo_name,createdon,modifiedon,_createdby_value";

function articleBundleFetchXml(cartId: string): string {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(cartId)) {
    throw new Error("The selected article bundle has an invalid ID.");
  }

  return [
    "<fetch>",
    "<entity name='octo_article'>",
    "<attribute name='octo_articleid'/>",
    "<attribute name='octo_name'/>",
    "<attribute name='octo_author'/>",
    "<attribute name='octo_source'/>",
    "<attribute name='octo_publishdate'/>",
    "<attribute name='octo_body'/>",
    "<attribute name='octo_url'/>",
    "<attribute name='octo_sortorder'/>",
    "<attribute name='createdon'/>",
    "<attribute name='createdby'/>",
    `<filter><condition attribute='octo_articlebundle' operator='eq' value='${cartId}'/></filter>`,
    "<order attribute='octo_sortorder'/>",
    "<order attribute='createdon'/>",
    "</entity>",
    "</fetch>",
  ].join("");
}

export async function listCarts(): Promise<Cart[]> {
  const result = await dataverseRequest<DataverseCollection<DataverseBundle>>(
    `${ARTICLE_BUNDLE_ENTITY_SET}?${bundleSelect}&$orderby=createdon desc`
  );
  return result.value.map((row) => mapBundle(row));
}

export async function getCart(cartId: string): Promise<Cart> {
  const [bundle, articleResult] = await Promise.all([
    dataverseRequest<DataverseBundle>(
      `${ARTICLE_BUNDLE_ENTITY_SET}(${cartId})?${bundleSelect}`
    ),
    dataverseRequest<DataverseCollection<DataverseArticle>>(
      `${ARTICLE_ENTITY_SET}?fetchXml=${encodeURIComponent(articleBundleFetchXml(cartId))}`
    ),
  ]);
  return mapBundle(bundle, articleResult.value.map(mapArticle));
}

export async function createCart(name: string): Promise<Cart> {
  const bundle = await dataverseRequest<DataverseBundle>(
    ARTICLE_BUNDLE_ENTITY_SET,
    {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ octo_name: name }),
    }
  );
  return mapBundle(bundle);
}

export async function renameCart(cartId: string, name: string): Promise<Cart> {
  await dataverseRequest<void>(`${ARTICLE_BUNDLE_ENTITY_SET}(${cartId})`, {
    method: "PATCH",
    body: JSON.stringify({ octo_name: name }),
  });
  return getCart(cartId);
}

export async function deleteCart(cartId: string): Promise<void> {
  await dataverseRequest<void>(`${ARTICLE_BUNDLE_ENTITY_SET}(${cartId})`, {
    method: "DELETE",
  });
}

export async function addArticle(
  cartId: string,
  article: ArticleMetadata
): Promise<Cart> {
  const current = await getCart(cartId);
  await dataverseRequest<void>(ARTICLE_ENTITY_SET, {
    method: "POST",
    body: JSON.stringify({
      octo_name: article.title,
      octo_author: article.author,
      octo_source: article.source,
      octo_publishdate: article.publishDate,
      octo_body: article.body,
      octo_url: article.url,
      octo_sortorder: current.articles.length,
      "octo_ArticleBundle@odata.bind": `/${ARTICLE_BUNDLE_ENTITY_SET}(${cartId})`,
    }),
  });
  return getCart(cartId);
}

export async function removeArticle(
  cartId: string,
  articleId: string
): Promise<Cart> {
  await dataverseRequest<void>(`${ARTICLE_ENTITY_SET}(${articleId})`, {
    method: "DELETE",
  });
  return getCart(cartId);
}

export async function reorderArticles(
  cartId: string,
  articleIds: string[]
): Promise<Cart> {
  await Promise.all(
    articleIds.map((articleId, index) =>
      dataverseRequest<void>(`${ARTICLE_ENTITY_SET}(${articleId})`, {
        method: "PATCH",
        body: JSON.stringify({ octo_sortorder: index }),
      })
    )
  );
  return getCart(cartId);
}

export async function inferArticle(
  content: string,
  metaTags: Record<string, string>
): Promise<Omit<ArticleMetadata, "url">> {
  const settings = await getAppSettings();
  if (!settings) throw new Error("Configure the Power Automate endpoint in Settings.");

  const flowAccessToken = await getFlowAccessToken();
  const response = await fetch(settings.flowInferenceUrl, {
    method: "POST",
    headers: {
      Accept: "application/json",
      Authorization: "Bearer".concat(" ", flowAccessToken),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ content, metaTags }),
  });

  if (!response.ok) {
    const details = await response.text();
    throw new Error(
      `Article inference failed (HTTP ${response.status})${details ? `: ${details}` : "."}`
    );
  }

  const envelope: unknown = await response.json();
  if (
    !isRecord(envelope) ||
    typeof envelope.success !== "boolean" ||
    typeof envelope.value !== "string"
  ) {
    throw new Error("Article inference returned an invalid response envelope.");
  }

  const flowResult: FlowInferenceEnvelope = {
    success: envelope.success,
    value: envelope.value,
  };
  if (!flowResult.success) {
    throw new Error(`Article inference was unsuccessful: ${flowResult.value}`);
  }

  let parsedValue: unknown;
  try {
    parsedValue = JSON.parse(flowResult.value);
  } catch {
    throw new Error("Article inference returned invalid JSON in its value property.");
  }
  if (!isRecord(parsedValue)) {
    throw new Error("Article inference value must contain a JSON object.");
  }

  const fields = ["source", "title", "author", "publishDate", "body"] as const;
  for (const field of fields) {
    if (
      parsedValue[field] !== undefined &&
      parsedValue[field] !== null &&
      typeof parsedValue[field] !== "string"
    ) {
      throw new Error(`Article inference returned an invalid ${field} value.`);
    }
  }

  return {
    source: nullableString(parsedValue, "source"),
    title: nullableString(parsedValue, "title"),
    author: nullableString(parsedValue, "author"),
    publishDate: nullableString(parsedValue, "publishDate"),
    body: nullableString(parsedValue, "body"),
  };
}
