#!/usr/bin/env python3
"""Save one day's five MapTap places into maptap-places.json.

Usage: python3 scripts/save_maptap_places.py YYYY-MM-DD "Place, Country" x5

Each place is written "Place, Region, Country" with the country last, exactly as
MapTap's official history page lists it (story titles left out), e.g.
"San Diego, California, USA" or "Kobe, Japan". The site turns the last part into
a country and copies the places into that day's puzzle details when nobody has
entered them yet.
"""
import datetime, json, os, sys

KEEP_DAYS = 120
PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "maptap-places.json")

def main(argv):
    if len(argv) != 6:
        sys.exit("need: DATE and exactly 5 places")
    date_s, places = argv[0], [p.strip() for p in argv[1:]]
    date = datetime.date.fromisoformat(date_s)
    for p in places:
        if not p or len(p) > 160 or "," not in p:
            sys.exit(f'each place must look like "Place, Country": {p!r}')
    data = {"days": {}}
    if os.path.exists(PATH):
        with open(PATH) as f:
            data = json.load(f)
    data.setdefault("days", {})[date_s] = {"places": places, "source": "maptap.gg/history"}
    cutoff = (date - datetime.timedelta(days=KEEP_DAYS)).isoformat()
    data["days"] = {d: v for d, v in sorted(data["days"].items()) if d >= cutoff}
    with open(PATH, "w") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.write("\n")
    print(f"saved 5 places for {date_s}")

if __name__ == "__main__":
    main(sys.argv[1:])
