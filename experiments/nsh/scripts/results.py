"""Summarize a set of completed measurements. No transcripts, keys or local paths."""

import argparse
import json
from collections import defaultdict
from pathlib import Path
from statistics import median

MIB = 1024**2
PARTS = ("window", "core", "bridge", "agent", "total")
REST = (
    "idle",
    "short-idle",
    "long-idle",
    "hidden",
    "hidden-idle",
    "restored",
    "approval",
    "end",
    "reloaded",
    "settled",
)


def read(path):
    return json.loads(path.read_text())


def stable(rows):
    if not rows:
        raise ValueError("Stage without samples")
    return {key: median(r[key] for r in rows) / MIB for key in PARTS}


def peaks(rows):
    # Maxima are by column. Only the total column gives a simultaneous sum.
    return {key: max(r[key] for r in rows) / MIB for key in PARTS}


def aggregate(items):
    columns = items[0]
    return {k: round(median(v[k] for v in items), 2) for k in columns}


def window(records):
    rest = defaultdict(list)
    turn = defaultdict(list)
    maximum = 0
    for record in records:
        e = {r["stage"]: r for r in record["events"]}
        samples = record["samples"]
        maximum = max(maximum, max(r["total"] for r in samples))
        for name in REST:
            at = e[name]["at"]
            recent = [r for r in samples if at - 500 <= r["at"] <= at - 60]
            if name != "approval":
                assert all(r["peers"] == 0 for r in recent), name
            rest[name].append(stable(recent))
        for name in ("short", "long", "background", "approval", "pi"):
            a = e[name + "-start"]["at"]
            b = e[name + "-end"]["at"]
            active = [r for r in samples if a <= r["at"] < b]
            high = peaks(active)
            assert high["agent"] > 0
            assert (high["bridge"] > 0) == (name in ("approval", "pi")), name
            turn[name].append(high)
    return {
        "rounds": len(records),
        "rest_mib": {k: aggregate(v) for k, v in rest.items()},
        "turn_peak_mib": {k: aggregate(v) for k, v in turn.items()},
        "max_total_mib": round(maximum / MIB, 2),
        "idle_peers": 0,
    }


def process(records):
    results = defaultdict(list)
    for record in records:
        assert len(record) == 6
        for item in record:
            provider = item["provider"]
            assert item["idle"]["peers"] == item["end"]["peers"] == 0
            timers = item["times"]
            peak = peaks(item["samples"])
            assert (peak["bridge"] > 0) == (provider != "codex")
            results[provider + "-" + item["step"]].append(
                {
                    "idle_mib": item["idle"]["total"] / MIB,
                    "end_mib": item["end"]["total"] / MIB,
                    **{k + "_peak_mib": v for k, v in peak.items() if k != "window"},
                    **{k + "_ms": timers[k] for k in ("bound", "message", "done")},
                }
            )
    return {
        "rounds": len(records),
        "turns": {k: aggregate(v) for k, v in results.items()},
        "idle_peers": 0,
    }


def glow(records):
    data = defaultdict(list)
    for record in records:
        e = {v["stage"]: v for v in record["events"]}
        for name in ("still", "off", "drift", "motion"):
            a = e[name + "-start"]
            b = e[name + "-end"]
            samples = [r for r in record["samples"] if a["at"] <= r["at"] < b["at"]]
            cpu = 100000 * (b["cpu_seconds"] - a["cpu_seconds"]) / (b["at"] - a["at"])
            data[name].append(
                {"total_mib": stable(samples)["total"], "ui_cpu_percent": cpu}
            )
    return {"rounds": len(records), "modes": {k: aggregate(v) for k, v in data.items()}}


def remote(records):
    samples = defaultdict(list)
    for record in records:
        for run in record:
            check = run["verification"]
            assert (
                check["transport"] == "loopback-tcp" and check["verifiedPairings"] == 2
            )
            assert check["remoteDecisions"] == check["resumed"] == 2
            assert (
                check["dispatches"]
                == check["users"]
                == check["rejections"]
                == check["closedTools"]
                == 3
            )
            for mode, stats in run["samples"].items():
                samples["+".join(check["devices"]) + "-" + mode].append(stats)
    return {
        "rounds": len(records),
        "node_includes_both_test_clients": True,
        "modes": {k: aggregate(v) for k, v in samples.items()},
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", type=Path)
    args = parser.parse_args()
    output = {}
    for kind, fn in (
        ("window", window),
        ("glow", glow),
        ("process", process),
        ("remote", remote),
    ):
        runs = [read(path) for path in sorted(args.folder.glob(kind + "-*.json"))]
        if runs:
            output[kind] = fn(runs)
    if not output:
        parser.error("No measurements in this folder")
    print(json.dumps(output, indent=2))
