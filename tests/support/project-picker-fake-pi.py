#!/usr/bin/env python3
"""Minimal Pi RPC fixture for isolated project-picker UI tests."""
import json
import sys

for line in sys.stdin:
    request = json.loads(line)
    command = request.get("type", "")
    response = {"id": request.get("id"), "type": "response", "command": command, "success": True}
    if command == "get_state":
        response["data"] = {"sessionId": "fixture", "sessionFile": None, "sessionName": "Fixture", "model": {"id": "fake", "provider": "fake", "name": "Fake"}, "thinkingLevel": "low"}
    elif command == "get_available_models":
        response["data"] = {"models": [{"id": "fake", "provider": "fake", "name": "Fake"}]}
    print(json.dumps(response), flush=True)
