import logging
import time
from typing import Any, Optional
from uuid import uuid4


def logged_get(
    client: Any,
    url: str,
    *,
    logger: logging.Logger,
    service: str,
    attempt: Optional[int] = None,
    max_attempts: Optional[int] = None,
    **kwargs: Any,
):
    """Perform client.get(url, **kwargs) and log the outbound call.

    Only selected diagnostic response headers are logged; bodies are never logged.
    """
    request_id = uuid4().hex[:12]
    attempt_info = f" (attempt {attempt}/{max_attempts})" if attempt else ""
    params = kwargs.get("params")
    logger.info(
        "-> %s GET %s request_id=%s%s params=%s",
        service,
        url,
        request_id,
        attempt_info,
        params if params else "-",
    )
    start = time.perf_counter()
    try:
        response = client.get(url, **kwargs)
    except Exception as e:
        elapsed_ms = (time.perf_counter() - start) * 1000
        logger.error(
            "<- %s GET %s request_id=%s%s FAILED after %.0fms: %s: %s",
            service,
            url,
            request_id,
            attempt_info,
            elapsed_ms,
            type(e).__name__,
            e,
        )
        raise
    elapsed_ms = (time.perf_counter() - start) * 1000
    level = logging.INFO if response.status_code < 400 else logging.WARNING
    logger.log(
        level,
        "<- %s GET %s request_id=%s%s status=%s %.0fms bytes=%s",
        service,
        url,
        request_id,
        attempt_info,
        response.status_code,
        elapsed_ms,
        len(response.content) if response.content is not None else 0,
    )
    if response.status_code >= 400:
        headers = {
            name: response.headers[name]
            for name in ("Content-Type", "Retry-After", "CF-Ray", "CF-Mitigated")
            if name in response.headers
        }
        logger.warning(
            "%s GET request_id=%s failure headers=%s", service, request_id, headers
        )
    return response
