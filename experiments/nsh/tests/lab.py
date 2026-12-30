"""Loopback-only native client fixtures. No real user files or model credentials."""

import base64
import gzip
import http.server
import json
import queue
import shutil
import sqlite3
import subprocess
import tempfile
import threading
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

LAB = Path(__file__).resolve().parents[1]
CORE = LAB / "out/worker/kettu-nsh-core"
NODE = shutil.which("node")
CLI = shutil.which("codex")
PI = shutil.which("pi")


def fixture_command(executable):
    # A CLI can start its own update helpers independently of the model URL.
    policy = (
        '(version 1)(allow default)(deny network-outbound (remote ip "*:*"))'
        '(allow network-outbound (remote ip "localhost:*"))'
    )
    return ["/usr/bin/sandbox-exec", "-p", policy, str(executable)]


def dump(value):
    return json.dumps(value, ensure_ascii=False)


class Model(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        try:
            self.handle_model()
        except (BrokenPipeError, ConnectionResetError):
            pass

    def handle_model(self):
        if self.path not in ["/v1/responses", "/v1/chat/completions"]:
            return self.send_error(404)
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        request = body.get("input", body.get("messages", []))
        prompts = []
        for item in request:
            if item.get("role") == "user":
                content = item.get("content", [])
                prompts.append(
                    content
                    if isinstance(content, str)
                    else "".join(p.get("text", "") for p in content)
                )
        self.server.prompts.append(prompts)
        self.server.outputs += [
            str(row["output"])
            for row in request
            if row.get("type") == "function_call_output"
        ]
        scenario = self.server.scenario
        self.server.scenario = "basic"
        if prompts and prompts[-1] in ("NSH_LOCAL_LONG", "NSH_LOCAL_BACKGROUND"):
            scenario = "long"
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        chunks = ["## Loopback\n\n", "流式 **回复** ", "完成。"]
        if scenario == "cancel":
            chunks = [f"chunk {i}\n\n" for i in range(150)]
        if scenario == "long":
            chunks = [
                (
                    f"## Section {i + 1}\n\n"
                    + "Test a **long** reply with a `snippet` and repeated words. " * 19
                )[:1022]
                + "\n\n"
                for i in range(120)
            ]
        if scenario == "hold":
            self.server.release.wait(8)
        interval = 0.022 if scenario == "long" else 0.08
        rid = "resp_" + uuid.uuid4().hex
        if self.path.endswith("completions"):

            def chat(delta, reason=None):
                v = {
                    "id": rid,
                    "object": "chat.completion.chunk",
                    "created": int(time.time()),
                    "model": "nsh-test",
                    "choices": [{"index": 0, "delta": delta, "finish_reason": reason}],
                }
                self.wfile.write(("data: " + dump(v) + "\n\n").encode())
                self.wfile.flush()

            chat({"role": "assistant"})
            for part in chunks:
                chat({"content": part})
                time.sleep(interval)
            chat({}, "stop")
            self.wfile.write(b"data: [DONE]\n\n")
            return

        def send(event, **extra):
            name = "response." + event
            self.wfile.write(
                (
                    "event: "
                    + name
                    + "\ndata: "
                    + dump(dict(type=name, **extra))
                    + "\n\n"
                ).encode()
            )
            self.wfile.flush()

        send("created", response={"id": rid, "status": "in_progress", "output": []})
        mid = "msg_" + uuid.uuid4().hex
        if scenario == "approval":
            args = {
                "cmd": "printf nsh-approval",
                "sandbox_permissions": "require_escalated",
                "justification": "May this local test print a word?",
            }
            item = {
                "id": mid,
                "type": "function_call",
                "arguments": dump(args),
                "call_id": "call_" + uuid.uuid4().hex,
                "name": "exec_command",
            }
            send("output_item.added", output_index=0, item=item)
        else:
            msg = {
                "id": mid,
                "type": "message",
                "role": "assistant",
                "phase": "final_answer",
                "status": "in_progress",
                "content": [],
            }
            send("output_item.added", output_index=0, item=msg)
            for part in chunks:
                send(
                    "output_text.delta",
                    item_id=mid,
                    delta=part,
                    content_index=0,
                    output_index=0,
                )
                time.sleep(interval)
            item = {
                **msg,
                "status": "completed",
                "content": [{"type": "output_text", "text": "".join(chunks)}],
            }
        send("output_item.done", output_index=0, item=item)
        send(
            "completed",
            response={
                "id": rid,
                "status": "completed",
                "output": [item],
                "usage": {"input_tokens": 12, "output_tokens": 5, "total_tokens": 17},
            },
        )


def fixtures(home):
    root = home / "kettu/state"
    root.mkdir(parents=True, exist_ok=True)
    rows = [
        {
            "id": f"test-{i}",
            "title": "本机会话 " + str(i + 1),
            "agentId": "codex" if i % 2 == 0 else "pi",
            "updatedAt": int(time.time() * 1000) - i * 301000,
            "projectPath": str(home / "project"),
        }
        for i in range(47)
    ]
    (root / "sessions.json").write_text(dump({"sessions": rows}))
    with sqlite3.connect(root / "threads.db") as db:
        db.execute(
            "CREATE TABLE entries(session_id TEXT,pos INTEGER,kind TEXT,json TEXT,PRIMARY KEY(session_id,pos))"
        )
        for i in range(106):
            if i % 2 == 0:
                kind, value = (
                    "user",
                    dump({"content": [{"type": "text", "text": "问题 " + str(i)}]}),
                )
            else:
                value = dump({"markdown": "**回答** " + str(i)})
                kind, value = (
                    "agent",
                    "KTGZ:" + base64.b64encode(gzip.compress(value.encode())).decode(),
                )
            db.execute(
                "INSERT INTO entries VALUES(?,?,?,?)", ("test-0", i, kind, value)
            )


@contextmanager
def isolated():
    with tempfile.TemporaryDirectory(prefix="kettu-nsh-check-") as path:
        home = Path(path) / "kettu-nsh-sample"
        home.mkdir(mode=0o700)
        path = str(home)
        for sub in [".codex", "pi", "tmp", "profile", "project"]:
            (home / sub).mkdir(mode=0o700)
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Model)
        server.prompts, server.outputs, server.scenario = [], [], "basic"
        server.release = threading.Event()
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        endpoint = f"http://127.0.0.1:{server.server_port}/v1"
        (home / ".codex/config.toml").write_text(f"""
cli_auth_credentials_store = "file"
model_provider = "loopback"
model = "gpt-5.4"
[model_providers.loopback]
name = "Loopback"
base_url = "{endpoint}"
wire_api = "responses"
requires_openai_auth = false
supports_websockets = false
[analytics]
enabled = false
""")
        (home / "pi/models.json").write_text(
            dump(
                {
                    "providers": {
                        "loopback": {
                            "baseUrl": endpoint,
                            "api": "openai-completions",
                            "apiKey": "fixture",
                            "models": [{"id": "nsh-test"}],
                        }
                    }
                }
            )
        )
        (home / "pi/settings.json").write_text(
            dump(
                {
                    "defaultProvider": "loopback",
                    "defaultModel": "nsh-test",
                    "retry": {"enabled": False},
                    "quietStartup": True,
                }
            )
        )
        env = {
            "HOME": path,
            "CFFIXED_USER_HOME": path,
            "TMPDIR": str(home / "tmp"),
            "KETTU_USER_DATA": str(home / "kettu"),
            "KETTU_NSH_HOME": str(home / "profile"),
            "KETTU_NSH_NODE": NODE,
            "KETTU_CODEX_BIN": CLI or "/missing",
            "KETTU_NSH_PI_BIN": PI or "/missing",
            "PI_CODING_AGENT_DIR": str(home / "pi"),
            "CODEX_HOME": str(home / ".codex"),
            "LANG": "zh_CN.UTF-8",
            "PATH": str(Path(NODE).parent) + ":/usr/bin:/bin:/usr/sbin:/sbin",
        }
        try:
            yield home, env, server
        finally:
            server.release.set()
            server.shutdown()
            server.server_close()
            worker.join(3)


class Client:
    def __init__(self, env, executable=CORE):
        self.p = subprocess.Popen(
            fixture_command(executable),
            cwd=env["HOME"],
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
        )
        self.q = queue.Queue()
        self.next = 0
        self.rows = []

        def read():
            for line in self.p.stdout:
                self.q.put(json.loads(line))
            self.q.put({"type": "eof"})

        self.reader = threading.Thread(target=read, daemon=True)
        self.reader.start()
        self.index()

    def write(self, **v):
        self.p.stdin.write((dump(v) + "\n").encode())
        self.p.stdin.flush()

    def recv(self, timeout=20):
        v = self.q.get(timeout=timeout)
        assert v["type"] not in ["fatal", "eof"], v["type"]
        return v

    def index(self):
        self.rows = []
        while True:
            m = self.recv()
            if m["type"] == "index":
                self.info = m
            elif m["type"] == "rows":
                self.rows.extend(m["rows"])
            elif m["type"] == "ready":
                return
            else:
                raise AssertionError(m["type"])

    def page(self, id, before=None):
        self.next += 1
        self.write(type="page", req=self.next, id=id, before=before)
        rows = []
        while True:
            m = self.recv()
            assert m["req"] == self.next and not m.get("error"), m.get("error")
            if m["type"] == "page":
                return rows, m["before"]
            assert m["type"] == "entry"
            rows.append(m["item"])

    def run(self, provider, text, id=None, hook=None, trace=False):
        self.next += 1
        self.write(type="send", req=self.next, provider=provider, text=text, id=id)
        start = time.monotonic()
        events = []
        while True:
            m = self.recv()
            assert m.get("req") == self.next, m.get("type")
            if trace and m["type"] != "message":
                print(
                    m["type"],
                    m.get("error"),
                    (m.get("row") or {}).get("mode"),
                    round(time.monotonic() - start, 3),
                    flush=True,
                )
            if hook:
                hook(m)
            events.append(m)
            if m["type"] == "done":
                return events

    def close(self):
        if self.p.poll() is None:
            self.p.stdin.close()
            self.p.wait(timeout=6)
        self.reader.join(1)
        self.p.stdout.close()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()
