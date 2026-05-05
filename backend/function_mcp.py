"""
MCP Server over Azure Functions — Streamable HTTP transport.

Implements the Model Context Protocol (MCP) with the streamable HTTP transport
so Copilot Studio can discover and invoke tools via OAuth 2.0 Dynamic Auth.

OAuth flow (mirrors example_mcp.py but implemented as Azure Functions):
  GET  /mcp/authorize          → proxy to Entra ID /authorize
  GET  /mcp/callback           → exchange Entra code → issue opaque MCP token
  POST /mcp/token              → swap short-lived code for bearer token
  POST /mcp/register           → RFC 7591 dynamic client registration
  GET  /mcp/.well-known/...    → OAuth discovery metadata
  POST /mcp                    → MCP JSON-RPC endpoint (tool listing + invocation)

New app registration required in Entra ID:
  - A dedicated "ArticleBriefing MCP" client app (CLIENT_ID / CLIENT_SECRET below)
  - API Permission: the existing function app's exposed scope
    (api://<FUNCTIONS_APP_CLIENT_ID>/.default) so this MCP server can call
    the ArticleBriefing API on behalf of the signed-in user.
  - Redirect URI: https://<your-functions-host>/api/mcp/callback

Environment variables (add to local.settings.json and App Settings):
  MCP_SERVER_URL        Full public URL of the MCP endpoint (include /mcp), e.g.
                        https://<name>.azurewebsites.net/api/mcp
                        (no trailing slash; used to build OAuth redirect URIs)
  MCP_CLIENT_ID         Client ID of the "ArticleBriefing MCP" app registration
  MCP_CLIENT_SECRET     Client secret of the MCP app registration
  MCP_API_SCOPE         Scope exposed by the main function app, e.g.
                        api://<api-app-client-id>/access_as_user
  ENTRA_TENANT_ID       Already present in local.settings.json
  FUNCTIONS_BASE_URL    Internal base URL to call the ArticleBriefing API, e.g.
                        http://localhost:7071/api  (local)
                        https://<name>.azurewebsites.net/api  (production)
"""

import json
import logging
import os
import secrets
import time
import urllib.parse

import httpx
import requests as _requests_lib
import azure.functions as func

# ── Blueprint ─────────────────────────────────────────────────────────────────
# Using a Blueprint keeps MCP concerns isolated from the main function_app.py.
# Register it in function_app.py with:
#   from function_mcp import bp as mcp_bp
#   app.register_blueprint(mcp_bp)
bp = func.Blueprint()

# ── Config ────────────────────────────────────────────────────────────────────
def _cfg(key: str, default: str = "") -> str:
    return os.environ.get(key, default)

TENANT_ID       = _cfg("ENTRA_TENANT_ID")
CLIENT_ID       = _cfg("MCP_CLIENT_ID")      # MCP-specific app registration client ID
CLIENT_SECRET   = _cfg("MCP_CLIENT_SECRET")  # MCP-specific app registration client secret
API_SCOPE       = _cfg("MCP_API_SCOPE")       # scope exposed by the ArticleBriefing API app registration
MCP_SERVER_URL  = _cfg("MCP_SERVER_URL")      # full public URL ending in /api/mcp, e.g. https://<host>/api/mcp
FUNCTIONS_BASE  = _cfg("FUNCTIONS_BASE_URL")  # base URL for calling the ArticleBriefing API (can be internal)

AUTHORITY       = f"https://login.microsoftonline.com/{TENANT_ID}"
ENTRA_AUTH_URL  = f"{AUTHORITY}/oauth2/v2.0/authorize"
ENTRA_TOKEN_URL = f"{AUTHORITY}/oauth2/v2.0/token"

# ── Persistent stores (Redis when configured; in-memory fallback for local dev) ──
#
# Redis is required in production to survive worker restarts and scale-out.
# Without it every `func start` reload wipes all active sessions, forcing
# Copilot Studio to re-authenticate on every restart.
#
# Set REDIS_HOST in local.settings.json to the Redis hostname. Authentication
# uses Entra ID (managed identity in production, DefaultAzureCredential locally).
# Access key auth is disabled by subscription policy.
#
# When REDIS_HOST is absent the fallback plain dicts are used — acceptable for
# local development but must NOT be used in production deployments.

_redis_client = None       # lazily initialised on first call to _get_redis()
_redis_init_done = False

_MEM_TOKENS: dict = {}     # in-memory fallback for token and short-lived code entries
_MEM_STATE: dict = {}      # in-memory fallback for OAuth state entries

_TOKEN_NS = "mcp:token:"   # Redis key namespace for tokens / short-lived codes
_STATE_NS = "mcp:state:"   # Redis key namespace for OAuth state params

# Key TTLs
_TTL_STATE = 600    # 10 min  — window to complete the OAuth browser dance
_TTL_CODE  = 300    # 5 min   — short-lived code between /callback and /token
_TTL_TOKEN = 86400  # 24 h    — long-lived opaque bearer token for Copilot Studio


def _get_redis():
    """Return a connected Redis client using Entra ID auth, or None for local dev."""
    global _redis_client, _redis_init_done
    if not _redis_init_done:
        _redis_init_done = True
        host = _cfg("REDIS_HOST")
        if host:
            try:
                import redis as _redis_mod
                from azure.identity import DefaultAzureCredential

                cred = DefaultAzureCredential()
                token = cred.get_token("https://redis.azure.com/.default")

                # Extract the managed identity Object ID from the JWT's 'oid' claim
                import json as _json, base64 as _b64
                _payload = token.token.split(".")[1]
                _payload += "=" * (4 - len(_payload) % 4)
                _oid = _json.loads(_b64.urlsafe_b64decode(_payload))["oid"]

                _redis_client = _redis_mod.Redis(
                    host=host,
                    port=6380,
                    ssl=True,
                    username=_oid,
                    password=token.token,
                    decode_responses=True,
                    socket_connect_timeout=5,
                )
                _redis_client.ping()
                logging.info("Redis store initialised (Entra ID auth).")
            except Exception:
                logging.exception(
                    "Redis init failed; falling back to in-memory store. "
                    "This is NOT suitable for production."
                )
    return _redis_client


def _store_get(ns: str, key: str, mem: dict) -> dict | None:
    """Fetch a JSON-serialised dict from Redis, or from the in-memory fallback."""
    r = _get_redis()
    if r:
        try:
            raw = r.get(f"{ns}{key}")
            return json.loads(raw) if raw else None
        except Exception:
            logging.exception("Redis GET failed for %s%s", ns, key)
            return None
    return mem.get(key)


def _store_set(ns: str, key: str, value: dict, ttl: int, mem: dict) -> None:
    """Persist a dict to Redis with a TTL, or store in the in-memory fallback."""
    r = _get_redis()
    if r:
        try:
            r.set(f"{ns}{key}", json.dumps(value), ex=ttl)
        except Exception:
            logging.exception("Redis SET failed for %s%s", ns, key)
    else:
        mem[key] = value


def _store_pop(ns: str, key: str, mem: dict) -> dict | None:
    """Atomically fetch-and-delete from Redis, or pop from the in-memory fallback."""
    r = _get_redis()
    if r:
        try:
            full = f"{ns}{key}"
            raw = r.get(full)
            if raw:
                r.delete(full)
                return json.loads(raw)
            return None
        except Exception:
            logging.exception("Redis GET+DEL failed for %s%s", ns, key)
            return None
    return mem.pop(key, None)


# ── MCP Protocol helpers ──────────────────────────────────────────────────────

def _json_response(body: dict, status: int = 200) -> func.HttpResponse:
    return func.HttpResponse(
        json.dumps(body),
        status_code=status,
        mimetype="application/json",
    )

def _extract_bearer(req: func.HttpRequest) -> str | None:
    auth = req.headers.get("Authorization", "")
    if auth.startswith("Bearer "):
        return auth[7:].strip()
    return None

def _resolve_entra_token(req: func.HttpRequest) -> str | None:
    """Resolve the MCP bearer token to a valid (auto-refreshed) Entra access token."""
    mcp_token = _extract_bearer(req)
    if not mcp_token:
        return None
    entry = _store_get(_TOKEN_NS, mcp_token, _MEM_TOKENS)
    if not entry:
        return None

    # Return cached access token if it's still valid.
    if int(time.time()) < entry.get("expires_at", 0):
        return entry["access_token"]

    # Access token expired — use the refresh token to get a new one silently.
    refresh_token = entry.get("refresh_token")
    if not refresh_token:
        logging.warning("Entra access token expired and no refresh token available; re-auth required.")
        return None

    logging.info("Entra access token expired; refreshing via refresh_token grant.")
    try:
        with httpx.Client() as client:
            resp = client.post(ENTRA_TOKEN_URL, data={
                "grant_type": "refresh_token",
                "client_id": CLIENT_ID,
                "client_secret": CLIENT_SECRET,
                "refresh_token": refresh_token,
                "scope": f"openid profile offline_access {API_SCOPE}",
            })
            new_data = resp.json()
    except Exception:
        logging.exception("Entra token refresh failed")
        return None

    if "access_token" not in new_data:
        logging.error("Entra token refresh returned no access_token: %s", new_data)
        return None

    # Update the entry and write it back explicitly. Redis stores a serialised
    # copy so in-memory mutation alone doesn't persist across workers.
    entry["access_token"] = new_data["access_token"]
    entry["expires_at"] = int(time.time()) + new_data.get("expires_in", 3600) - 60
    if "refresh_token" in new_data:  # Entra may rotate the refresh token
        entry["refresh_token"] = new_data["refresh_token"]
    _store_set(_TOKEN_NS, mcp_token, entry, _TTL_TOKEN, _MEM_TOKENS)

    return entry["access_token"]

# ── OAuth Discovery (RFC 8414 / RFC 9728) ────────────────────────────────────

def _auth_server_metadata() -> dict:
    return {
        "issuer": MCP_SERVER_URL,
        "authorization_endpoint": f"{MCP_SERVER_URL}/authorize",
        "token_endpoint": f"{MCP_SERVER_URL}/token",
        "registration_endpoint": f"{MCP_SERVER_URL}/register",
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none"],
    }

def _protected_resource_metadata() -> dict:
    return {
        "resource": MCP_SERVER_URL,
        "authorization_servers": [MCP_SERVER_URL],
    }

# Auth server metadata — all path variants Copilot Studio probes
# Azure Functions v2 doesn't support stacking multiple @route decorators on one
# function, so each path variant needs its own function.

@bp.route(route="mcp/.well-known/oauth-authorization-server", methods=["GET"])
def mcp_well_known_auth_server(req: func.HttpRequest) -> func.HttpResponse:
    return _json_response(_auth_server_metadata())

@bp.route(route="mcp/.well-known/oauth-authorization-server/mcp", methods=["GET"])
def mcp_well_known_auth_server_mcp(req: func.HttpRequest) -> func.HttpResponse:
    return _json_response(_auth_server_metadata())

@bp.route(route="mcp/.well-known/openid-configuration", methods=["GET"])
def mcp_well_known_openid(req: func.HttpRequest) -> func.HttpResponse:
    return _json_response(_auth_server_metadata())

@bp.route(route="mcp/.well-known/openid-configuration/mcp", methods=["GET"])
def mcp_well_known_openid_mcp(req: func.HttpRequest) -> func.HttpResponse:
    return _json_response(_auth_server_metadata())

# Protected resource metadata
@bp.route(route="mcp/.well-known/oauth-protected-resource", methods=["GET"])
def mcp_well_known_protected_resource(req: func.HttpRequest) -> func.HttpResponse:
    return _json_response(_protected_resource_metadata())

@bp.route(route="mcp/.well-known/oauth-protected-resource/mcp", methods=["GET"])
def mcp_well_known_protected_resource_mcp(req: func.HttpRequest) -> func.HttpResponse:
    return _json_response(_protected_resource_metadata())

# ── Dynamic Client Registration (RFC 7591) ────────────────────────────────────

@bp.route(route="mcp/register", methods=["POST"])
def mcp_register(req: func.HttpRequest) -> func.HttpResponse:
    try:
        body = req.get_json()
    except ValueError:
        body = {}
    return _json_response({
        "client_id": secrets.token_urlsafe(16),
        "client_id_issued_at": int(time.time()),
        "redirect_uris": body.get("redirect_uris", []),
        "grant_types": ["authorization_code"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "none",
    }, status=201)

# ── Authorization Endpoint ────────────────────────────────────────────────────

@bp.route(route="mcp/authorize", methods=["GET"])
def mcp_authorize(req: func.HttpRequest) -> func.HttpResponse:
    params = dict(req.params)
    state = params.get("state") or secrets.token_urlsafe(16)

    # Persist the agent platform's redirect_uri and state for /callback.
    _store_set(_STATE_NS, state, {
        "client_redirect_uri": params.get("redirect_uri"),
        "client_state": params.get("state"),
    }, _TTL_STATE, _MEM_STATE)

    entra_params = urllib.parse.urlencode({
        "client_id": CLIENT_ID,
        "response_type": "code",
        "redirect_uri": f"{MCP_SERVER_URL}/callback",
        # offline_access is required to receive a refresh_token so this server
        # can silently renew the Entra access token without forcing the user
        # to re-authenticate every hour.
        "scope": f"openid profile offline_access {API_SCOPE}",
        "state": state,
    })
    return func.HttpResponse(
        status_code=302,
        headers={"Location": f"{ENTRA_AUTH_URL}?{entra_params}"},
    )

# ── Entra ID Callback ─────────────────────────────────────────────────────────

@bp.route(route="mcp/callback", methods=["GET"])
def mcp_callback(req: func.HttpRequest) -> func.HttpResponse:
    params = dict(req.params)
    state = params.get("state")
    entra_code = params.get("code")

    stored = _store_pop(_STATE_NS, state, _MEM_STATE) or {}

    # Exchange the Entra authorization code for an Entra access token server-side.
    try:
        token_payload = {
            "grant_type": "authorization_code",
            "client_id": CLIENT_ID,
            "client_secret": CLIENT_SECRET,
            "code": entra_code,
            "redirect_uri": f"{MCP_SERVER_URL}/callback",
            "scope": f"openid profile offline_access {API_SCOPE}",
        }
        logging.info("Token exchange: client_id=%s, redirect_uri=%s, scope=%s, code_present=%s, secret_len=%d, token_url=%s",
                     CLIENT_ID, token_payload["redirect_uri"],
                     token_payload["scope"], bool(entra_code), len(CLIENT_SECRET), ENTRA_TOKEN_URL)
        # Use requests (not httpx) for reliable form-encoded POST to Entra token endpoint
        token_resp = _requests_lib.post(ENTRA_TOKEN_URL, data=token_payload)
        logging.info("Entra token response: status=%d, content_type=%s", token_resp.status_code, token_resp.headers.get("content-type", "?"))
        token_data = token_resp.json()
    except Exception as exc:
        logging.exception("Entra token exchange error")
        return _json_response({"error": "token_exchange_error", "detail": str(exc)}, status=502)

    if "access_token" not in token_data:
        logging.error("Entra token exchange failed (HTTP %s): %s", token_resp.status_code, token_data)
        return _json_response({"error": "token_exchange_failed", "detail": token_data}, status=502)

    mcp_code = secrets.token_urlsafe(32)
    # Store under a short-lived code (must be exchanged at /token within _TTL_CODE).
    _store_set(_TOKEN_NS, mcp_code, {
        "access_token": token_data["access_token"],
        "refresh_token": token_data.get("refresh_token"),
        "expires_at": int(time.time()) + token_data.get("expires_in", 3600) - 60,
    }, _TTL_CODE, _MEM_TOKENS)

    agent_redirect = stored.get("client_redirect_uri", "")
    agent_state = stored.get("client_state", "")
    qs = urllib.parse.urlencode({"code": mcp_code, "state": agent_state})
    return func.HttpResponse(
        status_code=302,
        headers={"Location": f"{agent_redirect}?{qs}"},
    )

# ── Token Endpoint ────────────────────────────────────────────────────────────

@bp.route(route="mcp/token", methods=["POST"])
def mcp_token(req: func.HttpRequest) -> func.HttpResponse:
    # Support both form-encoded and JSON bodies
    try:
        body = req.get_json()
        mcp_code = body.get("code")
    except ValueError:
        raw = req.get_body().decode()
        form = dict(urllib.parse.parse_qsl(raw))
        mcp_code = form.get("code")

    token_entry = _store_pop(_TOKEN_NS, mcp_code, _MEM_TOKENS) if mcp_code else None
    if not token_entry:
        return _json_response({"error": "invalid_grant"}, status=400)

    mcp_access_token = secrets.token_urlsafe(32)
    # Promote from short-lived code to long-lived bearer token Copilot Studio holds.
    _store_set(_TOKEN_NS, mcp_access_token, token_entry, _TTL_TOKEN, _MEM_TOKENS)

    # Advertise 24 h to Copilot Studio — the server transparently refreshes the
    # underlying Entra access token so the same opaque token stays valid well
    # beyond the 1-hour Entra access token lifetime.
    return _json_response({
        "access_token": mcp_access_token,
        "token_type": "Bearer",
        "expires_in": 86400,
    })

# ── MCP JSON-RPC endpoint ─────────────────────────────────────────────────────
#
# MCP over streamable HTTP uses a single POST /mcp endpoint.
# The client sends JSON-RPC 2.0 messages; responses are either:
#   - direct JSON (for synchronous results)
#   - text/event-stream (SSE) for streaming
#
# Copilot Studio uses the synchronous JSON path, so we respond with
# application/json. Add SSE streaming here if needed in the future.

_TOOL_DEFINITIONS = [
    {
        "name": "list_carts",
        "description": (
            "List all article briefing carts shared across the team. "
            "Returns each cart's id, name, creator, article count, and last updated date."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {},
            "required": [],
        },
    },
    {
        "name": "get_cart",
        "description": (
            "Get the full details of an article briefing cart, including all saved articles "
            "(title, author, source, publish date, body, and URL). "
            "Accepts either a cart id (UUID) or the cart name."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "cart_id": {
                    "type": "string",
                    "description": "The UUID of the cart. Provide this OR cart_name.",
                },
                "cart_name": {
                    "type": "string",
                    "description": "The human-readable name of the cart. Provide this OR cart_id.",
                },
            },
            "required": [],
        },
    },
]


async def _call_api(path: str, entra_token: str, method: str = "GET", body: dict | None = None) -> tuple[int, dict]:
    """Call the ArticleBriefing Azure Functions API on behalf of the signed-in user."""
    url = f"{FUNCTIONS_BASE}{path}"
    headers = {"Authorization": f"Bearer {entra_token}"}
    if body is not None:
        headers["Content-Type"] = "application/json"

    async with httpx.AsyncClient(timeout=30) as client:
        if method == "GET":
            resp = await client.get(url, headers=headers)
        else:
            resp = await client.post(url, headers=headers, json=body)
        try:
            data = resp.json()
        except Exception:
            data = {"raw": resp.text}
        return resp.status_code, data


def _mcp_error(req_id, code: int, message: str) -> func.HttpResponse:
    return _json_response({
        "jsonrpc": "2.0",
        "id": req_id,
        "error": {"code": code, "message": message},
    })


def _mcp_result(req_id, result) -> func.HttpResponse:
    return _json_response({
        "jsonrpc": "2.0",
        "id": req_id,
        "result": result,
    })


@bp.route(route="mcp", methods=["POST"])
def mcp_endpoint(req: func.HttpRequest) -> func.HttpResponse:
    # ── Parse JSON-RPC request ────────────────────────────────────────────────
    try:
        rpc = req.get_json()
    except ValueError:
        return _mcp_error(None, -32700, "Parse error")

    req_id = rpc.get("id")
    method = rpc.get("method", "")
    params = rpc.get("params", {})

    # ── MCP protocol handshake ────────────────────────────────────────────────
    if method == "initialize":
        return _mcp_result(req_id, {
            "protocolVersion": "2024-11-05",
            "serverInfo": {"name": "ArticleBriefing MCP", "version": "1.0.0"},
            "capabilities": {"tools": {}},
        })

    if method == "notifications/initialized":
        # One-way notification — no response body needed (return empty 200)
        return func.HttpResponse(status_code=200)

    # ── tools/list ────────────────────────────────────────────────────────────
    if method == "tools/list":
        return _mcp_result(req_id, {"tools": _TOOL_DEFINITIONS})

    # ── tools/call ────────────────────────────────────────────────────────────
    if method == "tools/call":
        entra_token = _resolve_entra_token(req)
        if not entra_token:
            return _mcp_error(req_id, -32001, "Unauthorized: missing or invalid bearer token")

        tool_name = params.get("name")
        arguments = params.get("arguments", {})

        if tool_name == "list_carts":
            return _handle_list_carts(req_id, entra_token)

        if tool_name == "get_cart":
            return _handle_get_cart(req_id, entra_token, arguments)

        return _mcp_error(req_id, -32601, f"Unknown tool: {tool_name!r}")

    return _mcp_error(req_id, -32601, f"Method not found: {method!r}")


# ── Tool handlers ─────────────────────────────────────────────────────────────

def _handle_list_carts(req_id, entra_token: str) -> func.HttpResponse:
    try:
        status, data = _run_async(_call_api("/carts", entra_token))
    except Exception as exc:
        return _mcp_error(req_id, -32000, str(exc))

    if status != 200:
        return _mcp_error(req_id, -32000, f"API error {status}: {data}")

    carts = data if isinstance(data, list) else []
    lines = []
    for cart in carts:
        count = len(cart.get("articles", []))
        created = cart.get("createdAt", "")[:10]
        updated = cart.get("updatedAt", "")[:10]
        creator = cart.get("createdBy", "unknown")
        lines.append(f"- **{cart['name']}** (id: `{cart['id']}`) — {count} article(s), created {created} by {creator}, last updated {updated}")

    text = "## Article Briefing Carts\n\n" + ("\n".join(lines) if lines else "_No carts found._")
    return _mcp_result(req_id, {
        "content": [{"type": "text", "text": text}],
        "isError": False,
    })


def _handle_get_cart(req_id, entra_token: str, arguments: dict) -> func.HttpResponse:
    cart_id = (arguments.get("cart_id") or "").strip()
    cart_name = (arguments.get("cart_name") or "").strip()

    if not cart_id and not cart_name:
        return _mcp_error(req_id, -32602, "Provide either cart_id or cart_name")

    # If only name given, fetch all carts first to resolve the id
    if not cart_id:
        try:
            status, data = _run_async(_call_api("/carts", entra_token))
        except Exception as exc:
            return _mcp_error(req_id, -32000, str(exc))

        if status != 200:
            return _mcp_error(req_id, -32000, f"API error {status}: {data}")

        carts = data if isinstance(data, list) else []
        match = next(
            (c for c in carts if c.get("name", "").lower() == cart_name.lower()),
            None,
        )
        if not match:
            return _mcp_error(req_id, -32602, f"No cart found with name: {cart_name!r}")
        cart_id = match["id"]

    try:
        status, cart = _run_async(_call_api(f"/carts/{cart_id}", entra_token))
    except Exception as exc:
        return _mcp_error(req_id, -32000, str(exc))

    if status == 404:
        return _mcp_error(req_id, -32602, f"Cart not found: {cart_id!r}")
    if status != 200:
        return _mcp_error(req_id, -32000, f"API error {status}: {cart}")

    # Format as readable Markdown
    articles = cart.get("articles", [])
    creator = cart.get("createdBy", "unknown")
    created = cart.get("createdAt", "")[:10]
    updated = cart.get("updatedAt", "")[:10]
    lines = [f"# {cart['name']}", f"*{len(articles)} article(s) · created {created} by {creator} · last updated {updated}*", ""]
    for i, a in enumerate(articles, 1):
        lines.append(f"## {i}. {a.get('title') or 'Untitled'}")
        meta = " · ".join(filter(None, [a.get("source"), a.get("author"), (a.get("publishDate") or "")[:10]]))
        if meta:
            lines.append(f"*{meta}*")
        if a.get("url"):
            lines.append(f"[{a['url']}]({a['url']})")
        if a.get("body"):
            lines.append("")
            lines.append(a["body"])
        lines.append("")

    return _mcp_result(req_id, {
        "content": [{"type": "text", "text": "\n".join(lines)}],
        "isError": False,
    })


def _run_async(coro):
    """Run an async coroutine from a synchronous Azure Functions handler."""
    import asyncio
    import concurrent.futures
    try:
        loop = asyncio.get_event_loop()
        if loop.is_running():
            # Can't run_until_complete on an already-running loop — use a thread
            with concurrent.futures.ThreadPoolExecutor() as pool:
                return pool.submit(asyncio.run, coro).result()
        return loop.run_until_complete(coro)
    except RuntimeError:
        return asyncio.run(coro)
