#!/usr/bin/env python3
"""A local Harness protocol fixture; no provider or persistent session store."""
import argparse
import base64
import hashlib
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("--requests", required=True)
parser.add_argument("--catalog-delay-ms", type=int, default=0)
parser.add_argument("--fail-catalog-once", action="store_true")
parser.add_argument("--session-delay-ms", type=int, default=0)
parser.add_argument("--selection-delay-ms", type=int, default=0)
parser.add_argument("--fail-selection-once", action="store_true")
options, _ = parser.parse_known_args()
lock = threading.Lock()
catalog_calls = 0
selection_calls = 0
selection = {"provider": "fixture", "model": "fixture-model", "reasoningEffort": "high"}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def do_GET(self):
        if self.headers.get("Upgrade", "").lower() == "websocket":
            key = self.headers["Sec-WebSocket-Key"]
            accept = base64.b64encode(hashlib.sha1(
                (key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()
            self.send_response(101)
            self.send_header("Upgrade", "websocket")
            self.send_header("Connection", "Upgrade")
            self.send_header("Sec-WebSocket-Accept", accept)
            self.end_headers()
            # The adapter only needs an open stream socket for these tests. Unary
            # calls expose the session baseline and acknowledge the first prompt.
            while self.connection.recv(65536):
                pass
            self.close_connection = True
        else:
            self.send_response(303)
            self.send_header("Set-Cookie", "dsh-auth-fixture=fixture; HttpOnly")
            self.send_header("Content-Length", "0")
            self.end_headers()

    def do_POST(self):
        global catalog_calls, selection_calls, selection
        envelope = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        method = envelope["method"]
        args = envelope["payload"]["args"]
        with lock:
            with Path(options.requests).open("a") as log:
                log.write(json.dumps({"method": method, "atMs": int(time.time() * 1000)}) + "\n")
        result = {"ok": True, "value": {}}
        if method == "session/create":
            time.sleep(options.session_delay_ms / 1000)
            result["value"] = {"sessionId": "fixture-session"}
        elif method == "session/projections":
            result["value"] = {"values": {
                "modelSelection": {"next": dict(selection)},
                "permissions": {"currentValue": "workspace-write"},
            }}
        elif method == "models/catalog":
            with lock:
                catalog_calls += 1
                fail = options.fail_catalog_once and catalog_calls == 1
            time.sleep(options.catalog_delay_ms / 1000)
            if fail:
                result = {"ok": False, "error": {"code": "fixture/catalog-unavailable",
                                                  "message": "catalog temporarily unavailable"}}
            else:
                result["value"] = {"groups": [{"id": "fixture", "models": [{
                    "id": "fixture-model", "name": "Fixture Model",
                    "reasoning": {"efforts": [{"id": "low"}, {"id": "high"}]},
                }]}]}
        elif method == "session/selectModel":
            with lock:
                selection_calls += 1
                fail = options.fail_selection_once and selection_calls == 1
            time.sleep(options.selection_delay_ms / 1000)
            if fail:
                result = {"ok": False, "error": {"code": "fixture/selection-unavailable",
                                                   "message": "initial model selection temporarily unavailable"}}
            else:
                selection = {key: value for key, value in args["request"].items() if key != "sessionId"}
                result["value"] = {"selected": dict(selection)}
        elif method == "permissionPresets/catalog":
            # The stock harness table: two presets, named by their ids, and
            # `auto` only while the experimental integration is registered.
            # A profile-configured `read-only` preset is not in this fixture.
            result["value"] = {"options": [
                {"value": "workspace-write", "name": "workspace-write",
                 "description": "Write inside the workspace and permitted temporary directories; wider retries require approval."},
                {"value": "danger-full-access", "name": "danger-full-access",
                 "description": "Full file access without approval prompts."},
                {"value": "auto", "name": "auto",
                 "description": "Run without a sandbox after an experimental same-model review of every tool call."},
            ], "defaultOptions": [
                {"value": "workspace-write", "name": "workspace-write",
                 "description": "Write inside the workspace and permitted temporary directories; wider retries require approval."},
                {"value": "danger-full-access", "name": "danger-full-access",
                 "description": "Full file access without approval prompts."},
            ], "defaultPreset": "workspace-write"}
        elif method == "agentPresets/list":
            result["value"] = {"presets": [{"id": "standard", "name": "Standard", "isDefault": True}]}
        elif method == "commands/list":
            result["value"] = [{"name": "fixture", "description": "Fixture command"}]
        elif method == "session/list":
            result["value"] = {"items": [{
                "sessionId": "fixture-stored-session",
                "cwd": "/tmp/nexo-fixture-project",
                "projections": {"values": {"title": "Fixture conversation"}},
                "updatedAt": 1700000000000,
                "running": False,
            }]}
        body = json.dumps({"result": result}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
print(f"dsh web: http://127.0.0.1:{server.server_port}/?token=fixture", flush=True)
server.serve_forever()
