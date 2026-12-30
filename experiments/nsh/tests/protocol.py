"""Run against the local Rust executable. Use explicit test profiles and loopback only."""

import hashlib
import json
import os
import shlex
import subprocess
import time
import unittest

from lab import CLI, CORE, LAB, NODE, PI, Client, dump, fixtures, isolated


def messages(events):
    parts = {}
    for item in events:
        if item["type"] == "message":
            key = item["part"]
            old = "" if item["replace"] else parts.get(key, "")
            parts[key] = old + item["text"]
    return list(parts.values())


def types(events):
    return [item["type"] for item in events]


def success(events):
    done = events[-1]
    assert not done.get("error"), done.get("error")
    assert done["accepted"] and done["type"] == "done"
    return done["row"]


def children(pid):
    p = subprocess.run(
        ["/usr/bin/pgrep", "-P", str(pid)], capture_output=True, text=True, check=False
    )
    assert p.returncode in (0, 1)
    return [int(v) for v in p.stdout.split()]


def live(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


class Protocol(unittest.TestCase):
    def setUp(self):
        fixture = isolated()
        self.home, self.env, self.server = fixture.__enter__()
        self.addCleanup(fixture.__exit__, None, None, None)
        self.workspace = self.home / "profile/Workspace"
        self.workspace.mkdir()

    def configure_acp(self, mode):
        (self.home / "profile/acp.json").write_text(
            dump({"executable": NODE, "args": [str(LAB / "tests/peer.mjs")]})
        )
        (self.workspace / "scenario").write_text(mode)

    def choice(self, c, allow=False):
        def decide(m):
            if m["type"] == "approval":
                c.write(type="choose", req=c.next, token="wrong", allow=True)
                c.write(type="choose", req=c.next + 1, token=m["token"], allow=True)
                c.write(type="choose", req=c.next, token=m["token"], allow=allow)

        return decide

    def stop_on_output(self, c):
        def stop(m):
            if m["type"] == "message":
                c.write(type="stop", req=c.next)

        return stop

    def test_demo_profile_disallows_real_agents(self):
        self.configure_acp("once")
        (self.home / "profile/demo-only").touch()
        with Client(self.env) as c:
            self.assertEqual(c.info["providers"], ["demo"])
            for provider in ("codex", "acp", "pi"):
                result = c.run(provider, "DENIED")
                self.assertEqual(result[-1]["error"], "missingAgent")
                self.assertNotIn("running", types(result))
            self.assertFalse((self.workspace / "trace").exists())
            self.assertFalse(self.server.prompts)

    def test_project_metadata_boundary(self):
        repo = self.home / "project"
        metadata = repo / ".git"
        metadata.mkdir()

        def read(c, cwd):
            c.write(type="project", cwd=str(cwd))
            reply = c.recv()
            self.assertEqual(reply["type"], "project")
            return reply["branch"]

        with Client(self.env) as c:
            (metadata / "HEAD").write_text("ref: refs/heads/main\n")
            self.assertEqual(read(c, repo), "main")
            checkout = metadata / "worktrees" / "demo"
            checkout.mkdir(parents=True)
            (checkout / "HEAD").write_text("ref: refs/heads/perf/demo\n")
            marker = self.workspace / ".git"
            marker.write_text("gitdir: " + str(checkout) + "\n")
            self.assertIsNone(read(c, self.workspace))
            (checkout / "gitdir").write_text(str(marker) + "\n")
            self.assertEqual(read(c, self.workspace), "perf/demo")
            (checkout / "HEAD").unlink()
            (checkout / "HEAD").symlink_to(metadata / "HEAD")
            self.assertIsNone(read(c, self.workspace))
            self.assertIsNone(read(c, "."))

    def test_paginated_history_and_write_boundary(self):
        fixtures(self.home)
        db = self.home / "kettu/state/threads.db"
        before = hashlib.sha256(db.read_bytes()).digest()
        with Client(self.env) as c:
            self.assertEqual(len(c.rows), 47)
            self.assertEqual(c.rows[0]["title"], "本机会话 1")
            key = c.rows[0]["id"]
            cursor, all_rows, counts = None, [], []
            while True:
                page, cursor = c.page(key, cursor)
                counts.append(len(page))
                all_rows = page + all_rows
                if cursor is None:
                    break
            self.assertEqual(counts, [32, 32, 32, 10])
            self.assertEqual(
                [r["text"] for r in all_rows],
                [("问题 " if i % 2 == 0 else "**回答** ") + str(i) for i in range(106)],
            )
            for invalid in (key, "../threads/foo", "kettu/x' OR 1"):
                self.assertEqual(
                    c.run("demo", "hello", invalid)[-1]["error"], "unknown"
                )
            self.assertFalse(children(c.p.pid))
            c.write(
                type="send", req=20, provider="demo", text="hi", executable="/bin/sh"
            )
            self.assertEqual(c.recv()["error"], "invalid")
            c.write(type="page", req=21, id=key, before=-1)
            self.assertEqual(c.recv()["error"], "badCursor")
            proc = subprocess.run(
                [CORE],
                env=self.env,
                input=b"",
                capture_output=True,
                timeout=4,
                check=False,
            )
            self.assertEqual(json.loads(proc.stdout)["error"], "busyProfile")
        self.assertEqual(hashlib.sha256(db.read_bytes()).digest(), before)
        self.assertFalse(self.server.prompts)

    def test_acp_finished_tools_and_recorded_diff(self):
        with Client(self.env) as c:
            events = c.run("demo", "/basic --delay 5")
            self.assertFalse(events[-1]["error"])
            tools = [e["tool"] for e in events if e["type"] == "tool"]
            self.assertEqual(
                [e["kind"] for e in tools], ["read"] * 3 + ["edit", "edit", "execute"]
            )
            edits = [e for e in tools if e["kind"] == "edit"]
            self.assertEqual(
                [(e["path"], e["add"], e["remove"]) for e in edits],
                [("src/clock.ts", 4, 4), ("test/clock.test.ts", 11, 0)],
            )
            self.assertIn("+export function issueToken", edits[0]["patch"])
            self.assertNotIn("rawInput", dump(tools))
            self.assertNotIn(str(self.workspace), dump(tools))
            page, cursor = c.page(events[-1]["row"]["id"])
            self.assertIsNone(cursor)
            self.assertEqual([e["tool"] for e in page if e["role"] == "tool"], tools)
            self.assertEqual(
                [e["role"] for e in page],
                [
                    "user",
                    "agent",
                    "tool",
                    "tool",
                    "tool",
                    "tool",
                    "agent",
                    "tool",
                    "tool",
                    "agent",
                ],
            )
            self.assertFalse((self.workspace / "src").exists())

    def test_approval_withdrawn_and_parallel(self):
        with Client(self.env) as c:
            withdrawn = c.run("demo", "/permission --withdraw 50")
            # The SDK may finish a withdrawn permission with a cancelled outcome.
            self.assertIn(withdrawn[-1].get("error"), [None, "cancelled"])
            row = withdrawn[-1]["row"]
            self.assertTrue(row["writable"])
            self.assertEqual(types(withdrawn).count("approval"), 1)
            self.assertEqual(types(withdrawn).count("resolved"), 1)
            self.assertNotIn("allow", "".join(messages(withdrawn)))
            r = c.run("demo", "/permission", row["id"], hook=self.choice(c))
            prompt = next(e for e in r if e["type"] == "approval")
            self.assertEqual(prompt.get("command"), "pnpm test --filter login")
            self.assertEqual(prompt.get("reason"), "Runs the login tests")
            self.assertEqual(prompt.get("cwd"), str(self.workspace.resolve()))
            self.assertTrue(prompt["allow"])
            self.assertEqual(success(r)["mode"], "resume")
            self.assertIn("reject", "".join(messages(r)))
            page, _ = c.page(row["id"])
            self.assertEqual(
                [s["role"] for s in page[-4:]], ["user", "agent", "tool", "agent"]
            )
            self.assertIn("reject", page[-1]["text"])
            r = c.run("demo", "/parallel-permissions", hook=self.choice(c))
            success(r)
            self.assertEqual(types(r).count("approval"), 3)
            self.assertEqual(types(r).count("resolved"), 3)
            self.assertFalse(children(c.p.pid))

    def test_acp_load_no_replay_and_stale_session(self):
        self.configure_acp("load")
        with Client(self.env) as c:
            key = success(c.run("acp", "first"))["id"]
        with Client(self.env) as c:
            second = c.run("acp", "second", key)
            self.assertEqual(success(second)["mode"], "load")
            self.assertEqual(messages(second), ["new:second"])
            self.assertEqual(
                [v["text"] for v in c.page(key)[0]],
                ["first", "new:first", "second", "new:second"],
            )
            self.configure_acp("lost")
            error = c.run("acp", "no fallback", key)
            self.assertEqual(error[-1]["error"], "resume")
            self.assertNotIn("bound", types(error))
            self.assertEqual(len(c.page(key)[0]), 4)
            calls = (self.workspace / "trace").read_text().splitlines()
            self.assertEqual(calls.count("session/prompt"), 2)
            self.assertEqual(calls.count("session/new"), 1)
            self.assertFalse(children(c.p.pid))

    def test_acp_once_and_unsafe_grant(self):
        self.configure_acp("once")
        with Client(self.env) as c:
            r = c.run("acp", "unsafe", hook=self.choice(c, True))
            row = success(r)
            self.assertEqual(messages(r), ["decision:no"])
            self.assertEqual(row["mode"], "once")
            self.assertFalse(row["writable"])
            self.assertEqual(
                c.run("acp", "must not send", row["id"])[-1]["error"], "readOnly"
            )
            self.assertFalse(children(c.p.pid))

    def test_bridge_crash_cutoff_and_exit_during_approval(self):
        self.configure_acp("resume")
        with Client(self.env) as c:
            r = c.run("acp", "drop")
            self.assertEqual(r[-1]["error"], "lost")
            row = r[-1]["row"]
            self.assertEqual(row["mode"], "interrupted")
            self.assertFalse(row["writable"])
            self.assertFalse(children(c.p.pid))
            r = c.run("demo", "/cancel", hook=self.stop_on_output(c))
            self.assertEqual(r[-1]["error"], "cancelled")
            self.assertFalse(children(c.p.pid))
            c.write(type="send", req=20, provider="demo", text="/permission")
            while c.recv()["type"] != "approval":
                pass
            pids = children(c.p.pid)
            pids += children(pids[0])
            self.assertEqual(len(pids), 2)
            c.write(type="send", req=21, provider="demo", text="busy")
            self.assertEqual(c.recv()["error"], "busy")
        time.sleep(0.15)
        self.assertFalse(any(live(pid) for pid in pids))
        with Client(self.env) as c:
            self.assertFalse(
                next(v for v in c.rows if v["id"] == row["id"])["writable"]
            )

    def test_pi_waits_for_settled_and_skips_handled(self):
        peer = self.home / "pi-test"
        cmd = shlex.join([NODE, str(LAB / "tests/peer.mjs")])
        peer.write_text("#!/bin/sh\nexec " + cmd + ' "$@"\n')
        peer.chmod(0o700)
        self.env["KETTU_NSH_PI_BIN"] = str(peer)
        with Client(self.env) as c:
            r = c.run("pi", "compact")
            success(r)
            self.assertEqual(messages(r), ["after compaction"])
            success(c.run("pi", "handled"))
            self.assertFalse(children(c.p.pid))

    def test_unconfirmed_stop_is_read_only(self):
        self.configure_acp("resume")
        with Client(self.env) as c:

            def stop(m):
                if m["type"] == "accepted":
                    c.write(type="stop", req=c.next)

            r = c.run("acp", "hang", hook=stop)
            self.assertEqual(r[-1]["error"], "cancelled")
            self.assertEqual(r[-1]["row"]["mode"], "interrupted")
            self.assertFalse(r[-1]["row"]["writable"])
            self.assertFalse(children(c.p.pid))

    def test_interrupted_and_changed_profiles(self):
        self.configure_acp("resume")
        with Client(self.env) as c:
            row = success(c.run("acp", "first"))
            key = row["id"]
            self.assertEqual(c.run("demo", "mixed", key)[-1]["error"], "readOnly")
        agent = self.home / "profile/acp.json"
        original = agent.read_text()
        agent.write_text(dump({"executable": NODE, "args": ["different"]}))
        with Client(self.env) as c:
            self.assertEqual(c.rows[0]["mode"], "changed")
            self.assertEqual(c.run("acp", "changed", key)[-1]["error"], "readOnly")
        agent.write_text(original)
        metadata = self.home / "profile/threads" / key / "session.json"
        state = json.loads(metadata.read_text())
        state["inflight"] = True
        metadata.write_text(dump(state))
        with Client(self.env) as c:
            self.assertEqual(c.rows[0]["mode"], "interrupted")
            self.assertEqual(c.run("acp", "retry", key)[-1]["error"], "readOnly")
            self.assertEqual(len(c.page(key)[0]), 2)
            self.assertFalse(children(c.p.pid))

    @unittest.skipUnless(PI, "Requires the installed Pi CLI")
    def test_pi_reconfigured_agent_dir(self):
        with Client(self.env) as c:
            key = success(c.run("pi", "test profile"))["id"]
        self.env["PI_CODING_AGENT_DIR"] = str(self.home / "different-profile")
        with Client(self.env) as c:
            self.assertEqual(c.rows[0]["mode"], "changed")
            self.assertEqual(c.run("pi", "never send", key)[-1]["error"], "readOnly")
        self.assertEqual(len(self.server.prompts), 1)

    def exercise(self, provider):
        first, second = "LOCAL_NSH_FIRST_1", "LOCAL_NSH_SECOND_2"
        with Client(self.env) as c:
            r = c.run(provider, first)
            key = success(r)["id"]
            self.assertEqual(
                next(v["bridge"] for v in r if v["type"] == "running"), provider == "pi"
            )
            self.assertFalse(children(c.p.pid))
        with Client(self.env) as c:
            r = c.run(provider, second, key)
            self.assertEqual(success(r)["mode"], "resume")
            self.assertEqual(len(self.server.prompts), 2)
            self.assertEqual(
                [m for m in self.server.prompts[-1] if m in (first, second)],
                [first, second],
            )
            entries = c.page(key)[0]
            self.assertEqual([v["role"] for v in entries], ["user", "agent"] * 2)
            self.assertEqual(messages(r), [entries[-1]["text"]])
            self.assertEqual(messages(r)[0].count("完成。"), 1)
            self.assertFalse(children(c.p.pid))
            self.server.scenario = "cancel"
            r = c.run(provider, "LOCAL_NSH_STOP", key, hook=self.stop_on_output(c))
            self.assertEqual(r[-1]["error"], "cancelled")
            self.assertFalse(children(c.p.pid))

    @unittest.skipUnless(CLI, "Requires the installed Codex CLI")
    def test_real_codex(self):
        self.exercise("codex")
        with Client(self.env) as c:
            self.server.scenario = "approval"
            r = c.run("codex", "permission test", hook=self.choice(c))
            self.assertEqual(types(r).count("approval"), 1)
            prompt = next(e for e in r if e["type"] == "approval")
            self.assertIn("printf nsh-approval", prompt.get("command", ""))
            self.assertEqual(prompt.get("cwd"), str(self.workspace.resolve()))
            self.assertTrue(prompt["allow"])
            self.assertEqual(types(r).count("resolved"), 1)
            self.assertIn(r[-1].get("error"), ["cancelled", None])
            self.assertFalse(any("nsh-approval" in s for s in self.server.outputs))
            self.assertFalse(children(c.p.pid))

    @unittest.skipUnless(PI, "Requires the installed Pi CLI")
    def test_real_pi(self):
        self.exercise("pi")


if __name__ == "__main__":
    unittest.main(verbosity=2)
