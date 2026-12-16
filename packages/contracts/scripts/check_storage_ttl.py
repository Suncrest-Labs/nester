#!/usr/bin/env python3
"""Fail if a contract persistent-storage write is not followed by a TTL renewal.

Scans every non-test Rust source under contracts/*/src and also matches writes
that rustfmt splits across lines (`env.storage()\n    .persistent()\n    .set(`).
"""
from bisect import bisect_right
from pathlib import Path
import re
import sys

WINDOW_LINES = 14
WRITE = re.compile(r"\.persistent\(\)\s*\.set\s*\(")
# A direct extend_ttl, a local renewal helper (bump_persistent,
# extend_persistent_ttl), or an explicit `ttl-check: skip` marker comment.
RENEW = re.compile(
    r"\.persistent\(\)\s*\.extend_ttl\s*\(|\bbump_persistent\(|\bextend_persistent_ttl\(|ttl-check: skip"
)

root = Path(__file__).resolve().parents[1]
violations = []

for path in sorted((root / "contracts").glob("*/src/**/*.rs")):
    if path.name == "test.rs" or path.name.startswith("test_") or "tests" in path.parts:
        continue
    text = path.read_text(encoding="utf-8")
    line_starts = [0] + [i + 1 for i, c in enumerate(text) if c == "\n"]
    for match in WRITE.finditer(text):
        line = bisect_right(line_starts, match.start())
        end = line_starts[min(len(line_starts) - 1, line - 1 + WINDOW_LINES)]
        if "ttl-check: skip" in text[line_starts[max(0, line - 4)]:match.start()]:
            continue
        if not RENEW.search(text, match.end(), end):
            violations.append(f"{path.relative_to(root)}:{line}")

if violations:
    print("Persistent storage writes without a matching TTL renewal:")
    print("\n".join(violations))
    sys.exit(1)
print("storage TTL write check passed")
