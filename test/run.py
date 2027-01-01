"""Run one part of the tests: python3 run.py <part>. Needs the Silo binary on this machine; a running Silo is left alone.
Without a part: list them."""

import sys

import parts
import silo

names = [p.__name__ for p in parts.PARTS]
if len(sys.argv) != 2 or sys.argv[1] not in names:
    print(*names)
    silo.stop()
    sys.exit(len(sys.argv) != 1)
name = sys.argv[1]
number = names.index(name)
try:
    silo.start(8101 + 2 * number, parts.made_up_sites if name == "extra" else lambda web, real: {})
    parts.PARTS[number]()
finally:
    silo.stop()
print("FAILED" if silo.state["failed"] else "ALL PASSED", name, silo.state["failed"])
sys.exit(bool(silo.state["failed"]))
