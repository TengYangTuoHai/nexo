#!/usr/bin/env python3
"""A loopback SSH server for trying the phone app against this Mac.

The phone app has no local daemon: it reaches one over SSH. That makes it awkward
to look at on the simulator, where there is no machine to reach. This server is
the machine: it accepts one password, runs what the app asks it to run (the
daemon's own ensure script) with a home directory of the caller's choosing, and
forwards the channels the app opens for the daemon's WebSocket.

It is a development tool, not part of the app: it listens on 127.0.0.1 only, and
what it runs is what an ssh session would run anyway.

    python3 tests/support/ssh-server.py --home /tmp/nexo-phone/home --port 2222

Then, on the simulator, add a machine: host 127.0.0.1, port 2222, any user, and
the password printed on startup.
"""

import argparse
import importlib
import os
import select
import socket
import subprocess
import queue
import threading
import time


paramiko = importlib.import_module("paramiko")


class Server(paramiko.ServerInterface):
    def __init__(self, password, home, environment, accept_keys=False):
        self.password = password
        self.home = home
        self.environment = environment
        self.accept_keys = accept_keys
        self.transport = None
        self.sessions = 0
        # Channels opened as forwarded connections, by the id their request
        # announced: an accepted channel is handed to the forward that asked for
        # it. Session channels are never accepted, so they cannot be mistaken for
        # a forward (they would be if `accept` returned whichever came first).
        self.pending = {}
        self.pending_lock = threading.Lock()
        self.accepting = False
        self.loose = []

    def check_auth_password(self, username, password):
        if password != self.password:
            return paramiko.AUTH_FAILED
        print(f"auth: {username} from a phone")
        return paramiko.AUTH_SUCCESSFUL

    def check_auth_publickey(self, username, key):
        """A key the phone saved: any key is enough here, because this is a
        loopback stand-in and the key's own parsing is what the test checks."""
        if not self.accept_keys:
            return paramiko.AUTH_FAILED
        print(f"auth: {username} with a {key.get_name()} key")
        return paramiko.AUTH_SUCCESSFUL

    def get_allowed_auths(self, username):
        return "password,publickey" if self.accept_keys else "password"

    def check_channel_request(self, kind, chanid):
        return paramiko.OPEN_SUCCEEDED if kind == "session" else paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED

    def check_channel_exec_request(self, channel, command):
        """`sh -s`: the app writes the script to stdin and reads stdout."""
        script = command.decode(errors="replace")
        print(f"exec: {script!r}")

        def run():
            data = b""
            while True:
                chunk = channel.recv(65536)
                if not chunk:
                    break
                data += chunk
            result = subprocess.run(
                ["sh", "-s"],
                input=data,
                capture_output=True,
                env=self.environment,
                cwd=self.home,
            )
            if result.stdout:
                print(f"script answered: {result.stdout[:200]!r}")
                channel.sendall(result.stdout)
            if result.stderr:
                channel.sendall_stderr(result.stderr)
            channel.send_exit_status(result.returncode)
            channel.close()

        threading.Thread(target=run, daemon=True).start()
        return True

    def _accept_loop(self):
        while True:
            channel = self.transport.accept(1)
            if channel is None:
                continue
            with self.pending_lock:
                box = self.pending.pop(channel.get_id(), None)
            if box is None:
                # A session channel: its exec is already being answered by the
                # callback above, so this reference is just kept alive.
                self.loose.append(channel)
                continue
            box.put(channel)

    def _accept_once(self):
        with self.pending_lock:
            if self.accepting:
                return
            self.accepting = True
        threading.Thread(target=self._accept_loop, daemon=True).start()

    def check_channel_direct_tcpip_request(self, chanid, origin, destination):
        """`-L`: the app's forward. Its channel is routed to this request alone."""
        print(f"forward: {origin} asks for {destination}")
        box = queue.Queue()
        with self.pending_lock:
            self.pending[chanid] = box
        self._accept_once()

        def run():
            try:
                channel = box.get(timeout=20)
                target = socket.create_connection(destination, timeout=10)
                target.settimeout(None)

                def from_phone():
                    while True:
                        data = channel.recv(65536)
                        if not data:
                            break
                        target.sendall(data)
                    try:
                        target.shutdown(socket.SHUT_WR)
                    except OSError:
                        pass

                def from_daemon():
                    while True:
                        data = target.recv(65536)
                        if not data:
                            break
                        channel.sendall(data)
                    channel.close()

                threading.Thread(target=from_phone, daemon=True).start()
                from_daemon()
            except Exception as error:  # noqa: BLE001 - a dev tool logs and moves on
                print(f"forward ended: {error}")

        threading.Thread(target=run, daemon=True).start()
        return paramiko.OPEN_SUCCEEDED


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--home", required=True, help="the HOME the app's commands run with")
    parser.add_argument("--port", type=int, default=2222)
    parser.add_argument("--password", default="nexo")
    parser.add_argument("--host-key", default="/tmp/nexo-phone-ssh-hostkey")
    parser.add_argument("--path-prefix", default="", help="a directory to put first on PATH (target/debug)")
    parser.add_argument(
        "--accept-any-key",
        action="store_true",
        help="accept a public key sign-in (the phone tests a saved key this way)",
    )
    args = parser.parse_args()

    os.makedirs(args.home, exist_ok=True)
    # An ed25519 host key: the phone's client refuses RSA's SHA-1 signature, and
    # this is the key every modern ssh server presents anyway.
    if not os.path.exists(args.host_key):
        subprocess.run(
            ["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "nexo-phone-spike", "-f", args.host_key],
            check=True,
        )
    host_key = paramiko.Ed25519Key(filename=args.host_key)

    environment = {
        "HOME": args.home,
        "PATH": f"{args.path_prefix}:/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin",
        "LANG": "en_US.UTF-8",
        "TERM": "dumb",
    }

    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    listener.bind(("127.0.0.1", args.port))
    listener.listen(16)
    print(f"listening on 127.0.0.1:{args.port} as {os.environ.get('USER', 'you')} / {args.password}, home {args.home}")

    while True:
        client, address = listener.accept()
        def serve(client=client, address=address):
            transport = paramiko.Transport(client)
            transport.add_server_key(host_key)
            server = Server(args.password, args.home, environment, args.accept_any_key)
            server.transport = transport
            try:
                transport.start_server(server=server)
                # Session channels are answered by the callbacks above, and
                # forwarded ones are accepted by the forward that asked for them.
                # Accepting here would steal the session channel and close it.
                while transport.is_active():
                    time.sleep(0.5)
            except Exception as error:  # noqa: BLE001
                print(f"session from {address} ended: {error}")
            finally:
                transport.close()

        threading.Thread(target=serve, daemon=True).start()


if __name__ == "__main__":
    main()
