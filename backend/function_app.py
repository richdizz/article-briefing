import json
import logging
import os
import uuid
from datetime import datetime, timezone
from typing import Optional

import azure.functions as func
from azure.identity import DefaultAzureCredential, get_bearer_token_provider
from openai import AzureOpenAI

from auth import require_auth
from cosmos_db import get_container
from function_mcp import bp as mcp_bp

app = func.FunctionApp(http_auth_level=func.AuthLevel.ANONYMOUS)
app.register_blueprint(mcp_bp)

_openai_client: Optional[AzureOpenAI] = None


def _get_openai_client() -> AzureOpenAI:
    global _openai_client
    if _openai_client is None:
        api_key = os.environ.get("AZURE_OPENAI_API_KEY", "").strip()
        if api_key:
            # Local development: use API key when explicitly set in local.settings.json.
            _openai_client = AzureOpenAI(
                azure_endpoint=os.environ["AZURE_OPENAI_ENDPOINT"],
                api_key=api_key,
                api_version=os.environ.get("AZURE_OPENAI_API_VERSION", "2024-12-01-preview"),
            )
        else:
            # Production: use the function app's managed identity via DefaultAzureCredential.
            # Locally this falls back to az login credentials — run:
            #   az role assignment create --role "Cognitive Services OpenAI User" \
            #     --assignee <your-object-id> --scope <openai-resource-id>
            _openai_client = AzureOpenAI(
                azure_endpoint=os.environ["AZURE_OPENAI_ENDPOINT"],
                azure_ad_token_provider=get_bearer_token_provider(
                    DefaultAzureCredential(),
                    "https://cognitiveservices.azure.com/.default",
                ),
                api_version=os.environ.get("AZURE_OPENAI_API_VERSION", "2024-12-01-preview"),
            )
    return _openai_client


_SYSTEM_PROMPT = """
You are an article content extractor. You will receive the HTML output of the
Mozilla Readability library (which has already stripped global navigation, ads,
footers, and sidebars) plus optional structured meta tag hints.

Extract the following fields and return ONLY a JSON object with these exact keys:
  - source      (publication/site name)
  - title       (article headline)
  - author      (author name(s), or null if not found)
  - publishDate (ISO 8601 date string, or null if not found)
  - body        (the full article body as plain text — see rules below)

Rules for "body":
  - Include only the main article prose paragraphs.
  - Exclude: video player labels (e.g. "play", timestamps like "(1:04)"),
    author bio cards, social share buttons, reaction widgets, advertisement
    copy, liveblog section date headers, and any element whose class or
    surrounding context clearly marks it as UI chrome rather than article text.
  - If the page contains multiple articles separated by headings, return only
    the body of the primary/lead article (typically the longest section).
  - Return the body as plain paragraphs separated by newlines — no HTML tags.

If meta tag hints are provided, prefer them over body content for title, author,
publishDate, and source.

Return only the JSON object. Do not include any explanation or markdown fencing.
""".strip()


@app.route(route="article", methods=["POST"])
@require_auth
def article(req: func.HttpRequest) -> func.HttpResponse:
    logging.info("article function triggered.")

    try:
        body = req.get_json()
    except ValueError:
        return func.HttpResponse(
            json.dumps({"error": "Request body must be JSON"}),
            status_code=400,
            mimetype="application/json",
        )

    content: str = body.get("content", "").strip()
    if not content:
        return func.HttpResponse(
            json.dumps({"error": "Missing required field: content"}),
            status_code=400,
            mimetype="application/json",
        )

    # Build the user message — prepend structured meta hints when available.
    meta_tags: dict = body.get("metaTags", {})

    # Expand _jsonLd (raw structured data sent by the content script) into the
    # standard hint keys if they haven't already been set by <meta> tags.
    json_ld_raw = meta_tags.get("_jsonLd")
    if json_ld_raw:
        try:
            schemas = json.loads(json_ld_raw)
            if not isinstance(schemas, list):
                schemas = [schemas]
            for schema in schemas:
                if not isinstance(schema, dict):
                    continue
                if not meta_tags.get("article:published_time"):
                    date = schema.get("datePublished") or schema.get("dateModified")
                    if isinstance(date, str):
                        meta_tags["article:published_time"] = date
                if not meta_tags.get("article:author"):
                    author = schema.get("author")
                    if isinstance(author, str):
                        meta_tags["article:author"] = author
                    elif isinstance(author, list) and author:
                        name = author[0].get("name") if isinstance(author[0], dict) else None
                        if name:
                            meta_tags["article:author"] = name
                    elif isinstance(author, dict):
                        name = author.get("name")
                        if name:
                            meta_tags["article:author"] = name
                if not meta_tags.get("og:site_name"):
                    publisher = schema.get("publisher")
                    if isinstance(publisher, dict):
                        name = publisher.get("name")
                        if name:
                            meta_tags["og:site_name"] = name
        except (json.JSONDecodeError, AttributeError):
            pass

    meta_hint_lines = []
    META_LABEL_MAP = {
        "og:title": "Title hint",
        "og:site_name": "Site name hint",
        "og:description": "Description hint",
        "article:author": "Author hint",
        "article:published_time": "Published time hint",
        "article:section": "Section/category hint",
        "author": "Author hint",
    }
    for key, label in META_LABEL_MAP.items():
        if meta_tags.get(key):
            meta_hint_lines.append(f"{label}: {meta_tags[key]}")

    if meta_hint_lines:
        user_content = "[Meta tag hints]\n" + "\n".join(meta_hint_lines) + "\n\n[Article text]\n" + content
    else:
        user_content = content

    deployment = os.environ["AZURE_OPENAI_DEPLOYMENT"]

    try:
        client = _get_openai_client()
        response = client.chat.completions.create(
            model=deployment,
            messages=[
                {"role": "system", "content": _SYSTEM_PROMPT},
                {"role": "user", "content": user_content},
            ],
            temperature=0,
            max_tokens=4096,
        )
    except Exception as exc:
        logging.exception("Azure OpenAI call failed")
        return func.HttpResponse(
            json.dumps({"error": f"OpenAI request failed: {exc}"}),
            status_code=502,
            mimetype="application/json",
        )

    raw = response.choices[0].message.content or ""
    try:
        metadata = json.loads(raw)
    except json.JSONDecodeError:
        logging.error("OpenAI returned non-JSON: %s", raw)
        return func.HttpResponse(
            json.dumps({"error": "OpenAI returned unexpected format", "raw": raw}),
            status_code=502,
            mimetype="application/json",
        )

    return func.HttpResponse(
        json.dumps(metadata),
        status_code=200,
        mimetype="application/json",
    )


# ── Cart helpers ───────────────────────────────────────────────────────────

def _get_user_id(req: func.HttpRequest) -> str:
    """Return the user's object-id from the validated JWT, or '__local__' in dev."""
    claims = getattr(req, "token_claims", {}) or {}
    return claims.get("oid") or claims.get("sub") or "__local__"


def _get_user_display(req: func.HttpRequest) -> str:
    """Return a human-readable display name from the validated JWT claims."""
    claims = getattr(req, "token_claims", {}) or {}
    return (
        claims.get("name")
        or claims.get("preferred_username")
        or claims.get("upn")
        or claims.get("email")
        or _get_user_id(req)
    )


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


# ── Cart routes ────────────────────────────────────────────────────────────

@app.route(route="carts", methods=["GET"])
@require_auth
def list_carts(req: func.HttpRequest) -> func.HttpResponse:
    try:
        container = get_container()
        items = list(container.query_items(
            query="SELECT c.id, c.name, c.createdBy, c.createdAt, c.updatedAt, c.articles FROM c",
            enable_cross_partition_query=True,
        ))
        # Strip article bodies from the list response to keep payload small
        for item in items:
            for article in item.get("articles", []):
                article.pop("body", None)
        return func.HttpResponse(json.dumps(items), mimetype="application/json")
    except Exception as exc:
        logging.exception("list_carts failed")
        return func.HttpResponse(json.dumps({"error": str(exc)}), status_code=500, mimetype="application/json")


@app.route(route="carts", methods=["POST"])
@require_auth
def create_cart(req: func.HttpRequest) -> func.HttpResponse:
    user_id = _get_user_id(req)
    try:
        body = req.get_json()
    except ValueError:
        return func.HttpResponse(json.dumps({"error": "Request body must be JSON"}), status_code=400, mimetype="application/json")

    name = (body.get("name") or "").strip()
    if not name:
        return func.HttpResponse(json.dumps({"error": "name is required"}), status_code=400, mimetype="application/json")

    now = _now_iso()
    cart = {
        "id": str(uuid.uuid4()),
        "userId": user_id,
        "createdBy": _get_user_display(req),
        "name": name,
        "createdAt": now,
        "updatedAt": now,
        "articles": [],
    }
    try:
        get_container().create_item(cart)
        return func.HttpResponse(json.dumps(cart), status_code=201, mimetype="application/json")
    except Exception as exc:
        logging.exception("create_cart failed")
        return func.HttpResponse(json.dumps({"error": str(exc)}), status_code=500, mimetype="application/json")


@app.route(route="carts/{cartId}", methods=["GET"])
@require_auth
def get_cart(req: func.HttpRequest) -> func.HttpResponse:
    cart_id = req.route_params.get("cartId")
    try:
        cart = get_container().read_item(item=cart_id, partition_key=cart_id)
        return func.HttpResponse(json.dumps(cart), mimetype="application/json")
    except Exception as exc:
        status = 404 if "404" in str(exc) else 500
        return func.HttpResponse(json.dumps({"error": str(exc)}), status_code=status, mimetype="application/json")


@app.route(route="carts/{cartId}", methods=["DELETE"])
@require_auth
def delete_cart(req: func.HttpRequest) -> func.HttpResponse:
    cart_id = req.route_params.get("cartId")
    try:
        get_container().delete_item(item=cart_id, partition_key=cart_id)
        return func.HttpResponse(status_code=204)
    except Exception as exc:
        status = 404 if "404" in str(exc) else 500
        return func.HttpResponse(json.dumps({"error": str(exc)}), status_code=status, mimetype="application/json")


@app.route(route="carts/{cartId}", methods=["PATCH"])
@require_auth
def patch_cart(req: func.HttpRequest) -> func.HttpResponse:
    cart_id = req.route_params.get("cartId")

    try:
        body = req.get_json()
    except ValueError:
        return func.HttpResponse(json.dumps({"error": "Request body must be JSON"}), status_code=400, mimetype="application/json")

    op = body.get("op")

    try:
        container = get_container()
        cart = container.read_item(item=cart_id, partition_key=cart_id)
    except Exception as exc:
        status = 404 if "404" in str(exc) else 500
        return func.HttpResponse(json.dumps({"error": str(exc)}), status_code=status, mimetype="application/json")

    now = _now_iso()

    if op == "rename":
        name = (body.get("name") or "").strip()
        if not name:
            return func.HttpResponse(json.dumps({"error": "name is required"}), status_code=400, mimetype="application/json")
        cart["name"] = name

    elif op == "add_article":
        article_data = body.get("article") or {}
        url = article_data.get("url", "")
        if any(a.get("url") == url for a in cart["articles"]):
            return func.HttpResponse(
                json.dumps({"error": "Article already in cart", "code": "DUPLICATE"}),
                status_code=409, mimetype="application/json",
            )
        cart["articles"].append({
            "id": str(uuid.uuid4()),
            "title": article_data.get("title"),
            "author": article_data.get("author"),
            "source": article_data.get("source"),
            "publishDate": article_data.get("publishDate"),
            "body": article_data.get("body"),
            "url": article_data.get("url", ""),
            "addedAt": now,
            "addedBy": _get_user_display(req),
        })

    elif op == "remove_article":
        article_id = body.get("articleId")
        cart["articles"] = [a for a in cart["articles"] if a["id"] != article_id]

    elif op == "reorder":
        article_ids: list = body.get("articleIds") or []
        articles_by_id = {a["id"]: a for a in cart["articles"]}
        if set(article_ids) != set(articles_by_id.keys()):
            return func.HttpResponse(
                json.dumps({"error": "articleIds must contain exactly the same IDs as the cart's articles"}),
                status_code=400, mimetype="application/json",
            )
        cart["articles"] = [articles_by_id[aid] for aid in article_ids]

    else:
        return func.HttpResponse(json.dumps({"error": f"Unknown op: {op!r}"}), status_code=400, mimetype="application/json")

    cart["updatedAt"] = now
    try:
        container.replace_item(item=cart_id, body=cart)
        return func.HttpResponse(json.dumps(cart), mimetype="application/json")
    except Exception as exc:
        logging.exception("patch_cart replace failed")
        return func.HttpResponse(json.dumps({"error": str(exc)}), status_code=500, mimetype="application/json")

