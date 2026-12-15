"""Agent Guard gateway client. Python 3.10+, no third-party dependencies."""
import http.client
import json
from urllib.parse import urlsplit


class AgentGuard:
    def __init__(self, base: str, token: str):
        url = urlsplit(base)
        if (url.scheme != "https" and not (url.scheme == "http" and url.hostname == "127.0.0.1")) or (
            not url.hostname or url.username is not None or url.path or url.query or url.fragment or len(token) < 32
        ):
            raise ValueError("Invalid gateway or credential")
        self._url = url
        self._token = token

    def _send(self, path: str, body: dict) -> dict:
        transport = http.client.HTTPSConnection if self._url.scheme == "https" else http.client.HTTPConnection
        conn = transport(self._url.hostname, self._url.port, timeout=45)
        try:
            conn.request("POST", "/v1/" + path, json.dumps(body).encode(), {
                "Content-Type": "application/json", "Authorization": "Bearer " + self._token
            })
            result = conn.getresponse()
            if result.status != 200:
                raise RuntimeError(f"Gateway HTTP {result.status}. Reconcile uncertain outcomes before retry.")
            return json.loads(result.read())
        finally:
            conn.close()

    def grant(self, resource: str, ops: list[str], limit: int = 1) -> dict:
        return self._send("grant", {"resource": resource, "ops": ops, "limit": limit})

    def execute(self, *, task: str, resource: str, version: str, request_key: str,
                op: str, text: str | None = None) -> dict:
        command = {"task": task, "resource": resource, "version": version, "requestKey": request_key, "op": op}
        if text is not None:
            command["text"] = text
        return self._send("execute", command)

    def model(self, *, task: str, request_key: str, alias: str, prompt: str, max_output: int) -> dict:
        return self._send("model", {"task": task, "requestKey": request_key, "alias": alias,
                                    "prompt": prompt, "maxOutput": max_output})

    def model_status(self, task: str, request_key: str) -> dict:
        return self._send("model/status", {"task": task, "requestKey": request_key})

    def reconcile(self, request_key: str) -> dict:
        return self._send("reconcile", {"requestKey": request_key})
