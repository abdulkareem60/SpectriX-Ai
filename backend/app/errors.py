"""One error shape for every endpoint: {"error": {"code", "message", "details"}}."""

from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from google.api_core import exceptions as google_errors
from starlette.exceptions import HTTPException as StarletteHTTPException

STORAGE_LIMIT_MESSAGE = "The database has reached its usage limit. Data can't be read or saved until it resets."
STORAGE_DOWN_MESSAGE = "The database can't be reached right now."


def storage_error(exc: BaseException) -> tuple[str, str]:
    """(code, message) for a storage failure: a used-up quota is told apart from an outage."""
    if isinstance(exc, google_errors.ResourceExhausted):
        return "storage_limit_reached", STORAGE_LIMIT_MESSAGE
    return "storage_unavailable", STORAGE_DOWN_MESSAGE


class ApiError(Exception):
    def __init__(self, status_code: int, code: str, message: str, details: Any = None, headers: dict[str, str] | None = None):
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details
        self.headers = headers


def error_body(code: str, message: str, details: Any = None) -> dict[str, Any]:
    body: dict[str, Any] = {"code": code, "message": message}
    if details is not None:
        body["details"] = details
    return {"error": body}


def _clean_validation_errors(errors: list[dict[str, Any]]) -> list[dict[str, Any]]:
    # Keep location, message and type; drop echoed input so payloads are never reflected back.
    return [{"loc": list(e.get("loc", [])), "msg": e.get("msg", ""), "type": e.get("type", "")} for e in errors]


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def _api_error(_: Request, exc: ApiError) -> JSONResponse:
        return JSONResponse(error_body(exc.code, exc.message, exc.details), status_code=exc.status_code, headers=exc.headers)

    @app.exception_handler(RequestValidationError)
    async def _validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
        return JSONResponse(error_body("validation_error", "Request validation failed.", _clean_validation_errors(list(exc.errors()))), status_code=422)

    @app.exception_handler(StarletteHTTPException)
    async def _http_error(_: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = {404: "not_found", 405: "method_not_allowed"}.get(exc.status_code, "http_error")
        message = exc.detail if isinstance(exc.detail, str) else "Request failed."
        return JSONResponse(error_body(code, message), status_code=exc.status_code)

    # A Firestore failure (quota used up, outage, timeout) is a 503 the browser can read. Left to the catch-all below it
    # would be a 500 sent from outside the CORS middleware, which a browser can only report as "can't reach the server".
    @app.exception_handler(google_errors.GoogleAPIError)
    async def _storage_error(_: Request, exc: google_errors.GoogleAPIError) -> JSONResponse:
        code, message = storage_error(exc)
        return JSONResponse(error_body(code, message), status_code=503, headers={"Retry-After": "300"})

    @app.exception_handler(Exception)
    async def _unexpected(_: Request, __: Exception) -> JSONResponse:
        return JSONResponse(error_body("internal_error", "An unexpected error occurred."), status_code=500)
