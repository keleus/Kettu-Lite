"""macOS physical footprint. Only descendants of processes started here are counted."""

import argparse
import ctypes
import json
import os
import queue
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

LAB = Path(__file__).resolve().parents[1]
OUT = LAB / "out"
sys.path.insert(0, str(LAB / "tests"))
from lab import Client, fixture_command, fixtures, isolated


class Usage(ctypes.Structure):
    _fields_ = [("uuid", ctypes.c_uint8 * 16)] + [
        (k, ctypes.c_uint64)
        for k in (
            "user_time",
            "system_time",
            "pkg_idle_wkups",
            "interrupt_wkups",
            "pageins",
            "wired_size",
            "resident_size",
            "phys_footprint",
            "proc_start_abstime",
            "proc_exit_abstime",
        )
    ]


lib = ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True)
lib.proc_pid_rusage.argtypes = (ctypes.c_int, ctypes.c_int, ctypes.c_void_p)
lib.proc_listchildpids.argtypes = (ctypes.c_int, ctypes.c_void_p, ctypes.c_int)
lib.proc_pidpath.argtypes = (ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32)


def children(pid):
    pids = (ctypes.c_int * 64)()
    n = lib.proc_listchildpids(pid, pids, ctypes.sizeof(pids))
    return [p for p in pids[: max(0, n)] if p > 0]


def name(pid):
    buf = ctypes.create_string_buffer(4096)
    if lib.proc_pidpath(pid, buf, 4096) <= 0:
        return ""
    return os.path.basename(os.fsdecode(buf.value))


def footprint(root, ui):
    total = {"window": 0, "core": 0, "bridge": 0, "agent": 0, "peers": 0}
    programs = []

    def walk(pid, role):
        usage = Usage()
        if lib.proc_pid_rusage(pid, 0, ctypes.byref(usage)):
            return
        total[role] += usage.phys_footprint
        if role in ("bridge", "agent"):
            total["peers"] += 1
        for child in children(pid):
            exe = name(child)
            programs.append(exe)
            kind = (
                "core"
                if role == "window" and exe == "kettu-nsh-core"
                else "bridge"
                if role == "core" and exe == "node"
                else "agent"
            )
            walk(child, kind)

    walk(root, "window" if ui else "core")
    total["total"] = sum(total[k] for k in ("window", "core", "bridge", "agent"))
    return {**total, "programs": programs}


def make_probe(glow=False, cycles=0):
    target = OUT / "probe"
    if target.exists():
        shutil.rmtree(target)
    shutil.copytree(LAB / "ui", target)
    shutil.copyfile(
        LAB / "scripts" / ("glow-probe.ts" if glow else "window-probe.ts"),
        target / "probe.ts",
    )
    config = target / "nsh.json"
    data = json.loads(config.read_text())
    data["id"] = "local.kettu.nsh.sample"
    data["capabilities"]["windows"] = {"overlay": True}
    data["macos"]["activationPolicy"] = "accessory"
    config.write_text(json.dumps(data))
    entry = target / "App.tsx"
    script = entry.read_text()
    assert 'id="main"' in script and "setTimeout(s.connect" in script
    script = "import {measure} from './probe'\n" + script.replace(
        'id="main"',
        'id="main" level="desktopIcon" pointerEvents="none" shadow={false} activate={false} focusable={false} taskbar={false}',
    )
    args = "s,win,n" if glow else f"s,win,{cycles}"
    script = script.replace(
        "setTimeout(s.connect",
        "setTimeout(()=>void measure(" + args + "),50)\n  setTimeout(s.connect",
    )
    if glow:
        # Exercise both animations without activating a test window over the user's work.
        navigation = target / "navigation.ts"
        original = navigation.read_text()
        assert "('drift')" in original
        navigation.write_text(original.replace("('drift')", "('still')"))
        welcome = target / "Welcome.tsx"
        shader = welcome.read_text()
        assert (
            "!!win.state()?.focused" in shader
            and 'testID="motion"' in shader
            and "cycle.start()" in shader
        )
        welcome.write_text(
            shader.replace("!!win.state()?.focused", "true")
            .replace(
                "cycle.start()",
                """cycle.start()
            setTimeout(async () => {
              const value = await fade.getValue()
              if (value > 0 && value < 1) console.log("MEASURE_DRIFT_READY")
            }, 1800)""",
            )
            .replace(
                "const win = currentWindow()",
                'const win = currentWindow();console.log("MEASURE_REDUCED",reduceMotion())',
            )
            .replace(
                'testID="motion"',
                'testID="motion" onReady={()=>console.log("MEASURE_SHADER_READY")}',
            )
        )
    entry.write_text(script)
    chat = target / "Chat.tsx"
    view = chat.read_text()
    assert 'testID="thread"' in view
    chat.write_text(
        view.replace(
            'testID="thread"',
            """testID="thread"
      onViewableItemsChange={e=>{
        (globalThis as {lastVisible?:number}).lastVisible = e.viewableItems.reduce((n,v)=>Math.max(n,v.index+1),0)
      }}""",
        )
    )
    subprocess.run(
        [str(LAB.parent.parent / "node_modules/.bin/tsgo"), "-p", target, "--noEmit"],
        check=True,
        cwd=LAB,
    )
    subprocess.run(
        ["bash", "scripts/package.sh", target, OUT / "probe-app"], cwd=LAB, check=True
    )
    return OUT / "probe-app/Kettu NSH Lab.app/Contents/MacOS/KettuNSHLab"


def cpu_seconds(pid):
    value = subprocess.check_output(
        ["/bin/ps", "-p", str(pid), "-o", "time="], text=True
    ).strip()
    return sum(float(part) * 60**i for i, part in enumerate(reversed(value.split(":"))))


def sample_app(app, glow=False, cycles=0):
    with isolated() as (home, env, server):
        fixtures(home)
        # The macOS package passes HOME and PATH, not arbitrary environment overrides.
        support = home / "Library/Application Support"
        support.mkdir(parents=True)
        (support / "Kettu").symlink_to(home / "kettu")
        (home / ".pi").mkdir()
        (home / ".pi/agent").symlink_to(home / "pi")
        local = home / ".local/bin"
        local.mkdir(parents=True)
        for k, exe in (
            ("KETTU_NSH_PI_BIN", "pi"),
            ("KETTU_NSH_NODE", "node"),
            ("KETTU_CODEX_BIN", "codex"),
        ):
            (local / exe).symlink_to(env[k])
        samples = []
        events = []
        lines = queue.Queue()
        shader_ready = threading.Event()
        drift_ready = threading.Event()
        start = time.monotonic()
        proc = subprocess.Popen(
            fixture_command(app),
            cwd=home,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            env=env,
            start_new_session=True,
        )

        def read():
            for raw in proc.stdout:
                line = raw.decode(errors="replace")
                if "MEASURE_SHADER_READY" in line:
                    shader_ready.set()
                elif "MEASURE_DRIFT_READY" in line:
                    drift_ready.set()
                elif "MEASURE " in line:
                    lines.put(
                        json.JSONDecoder().raw_decode(line.split("MEASURE ", 1)[1])[0]
                    )
                elif "MEASURE_" in line or "error" in line.lower():
                    print(line[:210], flush=True)

        reader = threading.Thread(target=read, daemon=True)
        reader.start()
        stage = "launch"
        try:
            while proc.poll() is None:
                now = round(1000 * (time.monotonic() - start))
                if now > 90000 + cycles * 5000:
                    raise RuntimeError("Timed out at " + stage)
                snap = footprint(proc.pid, True)
                while not lines.empty():
                    message = lines.get_nowait()
                    stage = message["stage"]
                    event = {**message, "at": now, **snap}
                    if glow:
                        event["cpu_seconds"] = cpu_seconds(proc.pid)
                    print(
                        stage,
                        now,
                        message["units"],
                        message.get("visible"),
                        mib(snap["total"]),
                        mib(snap["window"]),
                        mib(snap["core"]),
                        snap["programs"],
                        flush=True,
                    )
                    events.append(event)
                samples.append({"at": now, "stage": stage, **snap})
                time.sleep(0.025)
        finally:
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=8)
            reader.join(2)
            proc.stdout.close()
        assert events and events[-1]["stage"] == "settled", (proc.returncode, stage)
        by_stage = {e["stage"]: e for e in events}
        if glow:
            if not drift_ready.is_set():
                raise RuntimeError("Native crossfade did not advance.")
            if not shader_ready.is_set():
                raise RuntimeError(
                    "The compositor did not draw the shader. Run this optional check with an unlocked display and motion enabled."
                )
            assert not server.prompts
            assert all(not event["peers"] and event["core"] > 0 for event in events)
            for mode in ("still", "off", "drift", "motion"):
                a, b = by_stage[mode + "-start"], by_stage[mode + "-end"]
                assert a["mode"] == b["mode"] == mode
                print(
                    mode,
                    round(
                        (b["cpu_seconds"] - a["cpu_seconds"])
                        * 100000
                        / (b["at"] - a["at"]),
                        2,
                    ),
                    "CPU %",
                    flush=True,
                )
            return {"events": events, "samples": samples}
        for stage in (
            "idle",
            "short-idle",
            "long-idle",
            "hidden-idle",
            "restored",
            "reloaded",
            "settled",
        ):
            assert not by_stage[stage]["peers"], stage
        for stage in ("long-idle", "restored", "reloaded"):
            assert by_stage[stage]["lastVisible"] == by_stage[stage]["messages"], stage
        assert (
            by_stage["hidden-idle"]["hidden"] and not by_stage["hidden-idle"]["visible"]
        )
        assert by_stage["hidden-idle"]["detached"] and by_stage["settled"]["detached"]
        assert not by_stage["restored"]["detached"]
        assert by_stage["restored"]["visible"] and not by_stage["restored"]["hidden"]
        for index in range(1, cycles + 1):
            hidden, shown = by_stage[f"sleep-{index}"], by_stage[f"wake-{index}"]
            assert (
                hidden["hidden"]
                and not shown["hidden"]
                and shown["lastVisible"] == shown["messages"]
            )
            assert not hidden["peers"] and not shown["peers"]
        short = by_stage["short-idle"]["units"]
        assert by_stage["long-idle"]["units"] == short + 120 * 1024
        assert all(
            by_stage[k]["units"] == short + 240 * 1024
            for k in ("hidden-idle", "restored", "reloaded", "settled")
        )
        assert len(server.prompts) == 4, len(server.prompts)
        return {"events": events, "samples": samples}


def mib(n):
    return round(n / 1048576, 2)


def sample_step(c, provider, step, key):
    samples = []
    since = time.monotonic()

    def elapsed():
        return round((time.monotonic() - since) * 1000, 1)

    running = threading.Event()

    def loop():
        while not running.wait(0.015):
            samples.append({"at": elapsed(), **footprint(c.p.pid, False)})

    thread = threading.Thread(target=loop, daemon=True)
    times = {}

    def watch(event):
        kind = event["type"]
        times.setdefault(kind, elapsed())
        if kind == "approval":
            time.sleep(0.2)
            c.write(type="choose", req=c.next, token=event["token"], allow=False)

    prompt = "/permission" if provider == "demo" else "LOCAL_PROBE_" + step
    idle = footprint(c.p.pid, False)
    thread.start()
    try:
        events = c.run(provider, prompt, key, hook=watch)
    finally:
        running.set()
        thread.join(1)
    done = events[-1]
    assert not done.get("error"), (provider, done.get("error"))
    end = footprint(c.p.pid, False)
    assert not end["peers"] and not idle["peers"]
    row = {
        "provider": provider,
        "step": step,
        "idle": idle,
        "end": end,
        "times": times,
        "samples": samples,
    }
    print(
        provider,
        step,
        "bound",
        times["bound"],
        "first",
        times["message"],
        "done",
        times["done"],
        "MiB",
        *[
            mib(max(v[k] for v in samples))
            for k in ("core", "bridge", "agent", "total")
        ],
        flush=True,
    )
    return row, done["row"]["id"]


def sample_process(provider):
    with isolated() as (home, env, server):
        fixtures(home)
        with Client(env) as c:
            results = []
            key = None
            for step in ("new", "resume"):
                row, key = sample_step(c, provider, step, key)
                results.append(row)
            assert len(server.prompts) == (0 if provider == "demo" else 2)
            return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--rounds", type=int, default=3)
    parser.add_argument("--cycles", type=int, default=0)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--window", action="store_true")
    group.add_argument("--glow", action="store_true")
    parser.add_argument("--out", type=Path, default=OUT / "measurements")
    opts = parser.parse_args()
    opts.out.mkdir(parents=True, exist_ok=True)
    if opts.cycles < 0 or (opts.cycles and not opts.window):
        parser.error("--cycles needs --window and a positive count")
    app = make_probe(opts.glow, opts.cycles) if opts.window or opts.glow else None
    for n in range(opts.rounds):
        if app:
            record = sample_app(app, opts.glow, opts.cycles)
            dest = opts.out / (("glow" if opts.glow else "window") + f"-{n + 1}.json")
        else:
            record = [r for p in ("codex", "pi", "demo") for r in sample_process(p)]
            dest = opts.out / f"process-{n + 1}.json"
        dest.write_text(json.dumps(record, indent=1) + "\n")
