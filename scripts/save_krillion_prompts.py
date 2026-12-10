#!/usr/bin/env python3
"""Save one day's Krillion prompts into krillion-prompts.json.

Usage: python3 scripts/save_krillion_prompts.py YYYY-MM-DD DIVE_NUMBER "prompt 1" ... "prompt 7"

The site reads krillion-prompts.json and copies the prompts into that day's
puzzle details when nobody has entered them yet. Krillion #1 was 2026-07-16,
so the dive number must equal (date - 2026-07-16) + 1.
"""
import datetime, json, os, sys

EPOCH = datetime.date(2026, 7, 16)
KEEP_DAYS = 120
PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "krillion-prompts.json")

def main(argv):
    if len(argv) != 9:
        sys.exit("need: DATE DIVE and exactly 7 prompts")
    date_s, dive_s, prompts = argv[0], argv[1], [p.strip() for p in argv[2:]]
    date = datetime.date.fromisoformat(date_s)
    dive = int(dive_s)
    expected = (date - EPOCH).days + 1
    if dive != expected:
        sys.exit(f"dive #{dive} does not match {date_s} (expected #{expected})")
    if any(not p or len(p) > 200 for p in prompts):
        sys.exit("each prompt must be 1-200 characters")
    data = {"days": {}}
    if os.path.exists(PATH):
        with open(PATH) as f:
            data = json.load(f)
    data.setdefault("days", {})[date_s] = {"dive": dive, "prompts": prompts, "source": "minutecryptic.today"}
    cutoff = (date - datetime.timedelta(days=KEEP_DAYS)).isoformat()
    data["days"] = {d: v for d, v in sorted(data["days"].items()) if d >= cutoff}
    with open(PATH, "w") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.write("\n")
    print(f"saved #{dive} for {date_s}")

if __name__ == "__main__":
    main(sys.argv[1:])
