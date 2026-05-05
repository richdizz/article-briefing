"""
Entra ID JWT validation for local development and production.

EasyAuth handles auth at the App Service host layer in production, but
doesn't exist when running locally with `func start`. This module validates
Bearer tokens directly against Microsoft's JWKS endpoint so the same code
works in both environments.

Set SKIP_AUTH=true in local.settings.json to bypass validation during
early development before you have an app registration configured.
"""

import logging
import os
import time
from functools import wraps
from typing import Callable, Optional

import jwt
import requests
from jwt import PyJWKClient
from azure.functions import HttpRequest, HttpResponse

_TENANT_ID = os.environ.get("ENTRA_TENANT_ID", "")
_CLIENT_ID = os.environ.get("ENTRA_CLIENT_ID", "")
_SKIP_AUTH = os.environ.get("SKIP_AUTH", "false").lower() == "true"

# Cache the JWKS client so key fetching isn't repeated on every request.
_jwks_client: Optional[PyJWKClient] = None


def _get_jwks_client() -> PyJWKClient:
    global _jwks_client
    if _jwks_client is None:
        jwks_uri = (
            f"https://login.microsoftonline.com/{_TENANT_ID}"
            "/discovery/v2.0/keys"
        )
        _jwks_client = PyJWKClient(jwks_uri, cache_keys=True)
    return _jwks_client


def _validate_token(token: str) -> dict:
    """Validate a Bearer token and return its decoded claims."""
    client = _get_jwks_client()
    signing_key = client.get_signing_key_from_jwt(token)

    return jwt.decode(
        token,
        signing_key.key,
        algorithms=["RS256"],
        audience=_CLIENT_ID,
        issuer=f"https://login.microsoftonline.com/{_TENANT_ID}/v2.0",
        options={"verify_exp": True},
    )


def require_auth(func: Callable) -> Callable:
    """
    Decorator that validates the Entra ID Bearer token on an HTTP-triggered
    Azure Function.

    Usage:
        @app.route(route="example")
        @require_auth
        def example(req: HttpRequest) -> HttpResponse:
            ...

    The decoded token claims are injected into req as req.token_claims.
    """

    @wraps(func)
    def wrapper(req: HttpRequest, *args, **kwargs) -> HttpResponse:
        if _SKIP_AUTH:
            logging.warning(
                "SKIP_AUTH is enabled — token validation bypassed. "
                "Do not use this in production."
            )
            req.token_claims = {}  # type: ignore[attr-defined]
            return func(req, *args, **kwargs)

        if not _TENANT_ID or not _CLIENT_ID:
            logging.error(
                "ENTRA_TENANT_ID and ENTRA_CLIENT_ID must be set in "
                "local.settings.json (or app settings in production)."
            )
            return HttpResponse(
                '{"error": "Server authentication misconfiguration"}',
                status_code=500,
                mimetype="application/json",
            )

        auth_header = req.headers.get("Authorization", "")
        if not auth_header.startswith("Bearer "):
            return HttpResponse(
                '{"error": "Missing or invalid Authorization header"}',
                status_code=401,
                mimetype="application/json",
            )

        token = auth_header[len("Bearer "):]

        try:
            claims = _validate_token(token)
            req.token_claims = claims  # type: ignore[attr-defined]
        except jwt.ExpiredSignatureError:
            return HttpResponse(
                '{"error": "Token has expired"}',
                status_code=401,
                mimetype="application/json",
            )
        except jwt.InvalidTokenError as exc:
            logging.warning("Token validation failed: %s", exc)
            return HttpResponse(
                '{"error": "Invalid token"}',
                status_code=401,
                mimetype="application/json",
            )

        return func(req, *args, **kwargs)

    return wrapper
