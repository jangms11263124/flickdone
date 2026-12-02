"""표준 라이브러리만 쓰는 Nest 내부 API·서명 URL 전송. 인증/주소를 출력하지 않는다."""

import json
from http.client import HTTPException
import ssl
import urllib.error
import urllib.request

from .worker_config import ConfigurationError, safe_url

MAX_JSON_BYTES = 1024 * 1024
MAX_SOURCE_BYTES = 100 * 1024**2


class ApiError(Exception):
    def __init__(self, status=0, code="NETWORK_UNAVAILABLE"):
        self.status, self.code = status, code
        super().__init__(code)

    @property
    def retryable(self):
        return self.status == 0 or self.status == 429 or self.status >= 500


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def tls_context():
    # create_default_context는 인증서·호스트 이름을 검증한다. 최소 버전만 명시한다.
    context = ssl.create_default_context()
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    return context


def opener():
    return urllib.request.build_opener(
        urllib.request.ProxyHandler({}),
        NoRedirect(),
        urllib.request.HTTPSHandler(context=tls_context()),
    )


def strict_json(data):
    def reject(_):
        raise ValueError()

    return json.loads(data, parse_constant=reject)


class NestApi:
    def __init__(self, config):
        self.config, self.http = config, opener()

    def post(self, operation, body, *, timeout=5):
        request = urllib.request.Request(
            self.config.base_url + "/internal/gpu/jobs/" + operation,
            data=json.dumps(body, allow_nan=False).encode(),
            method="POST",
            headers={
                "Authorization": "Bearer " + self.config.token,
                "Content-Type": "application/json",
            },
        )
        try:
            with self.http.open(request, timeout=max(0.01, timeout)) as response:
                if response.status == 204:
                    return None
                data = response.read(MAX_JSON_BYTES + 1)
                if len(data) > MAX_JSON_BYTES:
                    raise ValueError()
                value = strict_json(data)
                if not isinstance(value, dict):
                    raise ValueError()
                return value
        except urllib.error.HTTPError as error:
            code = "HTTP_FAILURE"
            try:
                value = strict_json(error.read(65536))
                candidate = value.get("error", {}).get("code")
                if candidate in {
                    "ATTEMPT_STALE",
                    "GPU_OUTPUT_MISSING",
                    "FILE_DELETED",
                    "UNAUTHORIZED",
                    "FORBIDDEN",
                }:
                    code = candidate
            except Exception:
                pass
            finally:
                error.close()
            raise ApiError(error.code, code) from None
        except (ValueError, TypeError):
            raise ApiError(502, "INVALID_RESPONSE") from None
        except (OSError, HTTPException):
            raise ApiError() from None


class SignedTransfers:
    def __init__(self):
        self.http = opener()

    def download(self, url, path, checkpoint):
        try:
            safe_url(url)
            with self.http.open(urllib.request.Request(url), timeout=15) as response:
                expected = response.headers.get("Content-Length")
                expected = int(expected) if expected is not None else None
                if expected is not None and not 0 < expected <= MAX_SOURCE_BYTES:
                    raise ApiError(400, "SOURCE_UNREADABLE")
                size = 0
                with path.open("wb") as target:
                    while True:
                        checkpoint()
                        chunk = response.read(1024 * 1024)
                        if not chunk:
                            break
                        size += len(chunk)
                        if size > MAX_SOURCE_BYTES:
                            raise ApiError(400, "SOURCE_UNREADABLE")
                        target.write(chunk)
                if size == 0 or (expected is not None and size != expected):
                    raise ApiError(400, "SOURCE_UNREADABLE")
            checkpoint()
        except urllib.error.HTTPError as error:
            error.close()
            raise ApiError(error.code, "TRANSFER_FAILED") from None
        except ConfigurationError:
            raise ApiError(400, "SOURCE_UNREADABLE") from None
        except (OSError, ValueError, HTTPException):
            raise ApiError() from None

    def upload(self, url, path, content_type, checkpoint):
        checkpoint()
        try:
            safe_url(url)
            with path.open("rb") as source:
                request = urllib.request.Request(
                    url,
                    data=source,
                    method="PUT",
                    headers={
                        "Content-Type": content_type,
                        "Content-Length": str(path.stat().st_size),
                    },
                )
                with self.http.open(request, timeout=15) as response:
                    response.read(65536)
            checkpoint()
        except urllib.error.HTTPError as error:
            error.close()
            raise ApiError(error.code, "TRANSFER_FAILED") from None
        except ConfigurationError:
            raise ApiError(400, "TRANSFER_FAILED") from None
        except (OSError, HTTPException):
            raise ApiError() from None
