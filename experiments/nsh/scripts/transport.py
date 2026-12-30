"""Pair two fixture clients on loopback and sample a Node compatibility process."""

import argparse
import json
import queue
import shutil
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from statistics import median

from measure import LAB, OUT, footprint, mib


def measure(desktops):
    cmd = [
        shutil.which("node"),
        str(OUT / "check-remote/remote.mjs"),
        "--loopback",
        "--measure",
    ]
    if desktops:
        cmd.append("--desktops")
    observed = {}
    result = None
    lines = queue.Queue()
    with tempfile.TemporaryDirectory() as tmp:
        env = {"HOME": tmp, "TMPDIR": tmp, "PATH": "/usr/bin:/bin"}
        p = subprocess.Popen(cmd, cwd=LAB, stdout=subprocess.PIPE, env=env, text=True)

        def read():
            for line in p.stdout:
                lines.put(line)

        reader = threading.Thread(target=read, daemon=True)
        reader.start()
        started = time.monotonic()
        try:
            while p.poll() is None or reader.is_alive() or not lines.empty():
                if time.monotonic() - started > 25:
                    raise RuntimeError("Loopback harness timed out")
                try:
                    line = lines.get(timeout=0.15)
                except queue.Empty:
                    continue
                if line.startswith("MEASURE_REMOTE "):
                    stage = line.split()[1]
                    time.sleep(0.16)
                    data = []
                    for _ in range(15):
                        sample = footprint(p.pid, True)
                        assert (
                            sample["core"] and sample["window"] and not sample["peers"]
                        )
                        data.append(sample)
                        time.sleep(0.032)
                    observed[stage] = {
                        name: mib(median(s[key] for s in data))
                        for name, key in (
                            ("node_mib", "window"),
                            ("rust_mib", "core"),
                            ("total_mib", "total"),
                        )
                    }
                elif line.startswith('{"protocol":'):
                    result = json.loads(line)
        finally:
            if p.poll() is None:
                p.terminate()
                p.wait(timeout=5)
            reader.join(1)
            p.stdout.close()
        assert p.returncode == 0 and result and result["verifiedPairings"] == 2
        assert (
            result["dispatches"]
            == result["users"]
            == result["rejections"]
            == result["closedTools"]
            == 3
        )
        assert set(observed) == {"listening", "connected", "reconnected"}
        return {"verification": result, "samples": observed}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--rounds", type=int, default=3)
    parser.add_argument("--out", type=Path, default=OUT / "measurements")
    opts = parser.parse_args()
    opts.out.mkdir(parents=True, exist_ok=True)
    for i in range(opts.rounds):
        record = [measure(desktops) for desktops in (False, True)]
        path = opts.out / f"remote-{i + 1}.json"
        path.write_text(json.dumps(record, indent=2) + "\n")
        for row in record:
            print(i + 1, row["verification"]["devices"], row["samples"], flush=True)


if __name__ == "__main__":
    main()
