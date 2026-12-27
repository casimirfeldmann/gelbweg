# /// script
# requires-python = ">=3.12"
# dependencies = ["garminconnect>=0.3.23"]
# ///
"""Download your Garmin Connect activities and courses as GPX, to import into Gelbweg.

    uv run tools/garmin_export.py

Asks for your Garmin email, password and (if set up) one-time code. The sign-in is kept in
~/.garminconnect, so later runs don't ask again. Files already downloaded are skipped.
Uses the unofficial python-garminconnect library, which can break when Garmin changes things.
"""

import argparse
import getpass
import re
import time
from collections import Counter
from pathlib import Path

from garminconnect import Garmin

ON_FOOT = "hiking,walking,casual_walking,trail_running,mountaineering"
TOKENS = Path.home() / ".garminconnect"
PAUSE_S = 0.5  # go easy on Garmin's servers


def sign_in() -> Garmin:
    code = lambda: input("One-time code from Garmin: ").strip()
    if TOKENS.exists():
        try:
            api = Garmin(prompt_mfa=code)
            api.login(str(TOKENS))
            return api
        except Exception as error:
            print(f"Saved sign-in no longer works ({error}).")
    api = Garmin(input("Garmin email: ").strip(), getpass.getpass("Garmin password: "),
                 prompt_mfa=code)
    api.login(str(TOKENS))
    return api


def file_name(number, title) -> str:
    safe = re.sub(r"[^\w\- ]+", "", str(title or "")).strip()[:60]
    return f"{number} {safe}".strip() + ".gpx"


def save(path: Path, download) -> str:
    if path.exists():
        return "already there"
    try:
        data = download()
    except Exception as error:
        print(f"  failed: {path.name}: {error}")
        return "failed"
    time.sleep(PAUSE_S)
    if b"<trkpt" not in data and b"<rtept" not in data:
        return "without GPS track"
    path.write_bytes(data)
    print(f"  {path.name}")
    return "downloaded"


def export_activities(api, folder: Path, types: set[str]) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    result, skipped, start = Counter(), Counter(), 0
    while page := api.get_activities(start, 100):
        for activity in page:
            kind = (activity.get("activityType") or {}).get("typeKey", "unknown")
            if kind not in types:
                skipped[kind] += 1
                continue
            number = activity["activityId"]
            date = str(activity.get("startTimeLocal", ""))[:10]
            path = folder / file_name(f"{date} {number}", activity.get("activityName"))
            result[save(path, lambda: api.download_activity(
                number, dl_fmt=Garmin.ActivityDownloadFormat.GPX))] += 1
        start += len(page)
    print("Activities:", dict(result) or "none of the chosen types")
    if skipped:
        print("Left out by type (add with --types):", dict(skipped))


def export_courses(api, folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    courses = api.get_courses()
    if isinstance(courses, dict):
        courses = courses.get("coursesForUser") or courses.get("courses") or []
    result = Counter()
    for course in courses:
        number = course["courseId"]
        path = folder / file_name(number, course.get("courseName"))
        result[save(path, lambda: api.download_course(number, "gpx"))] += 1
    print("Courses:", dict(result) or "none found")


def main(api=None, argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, default=Path.home() / "gelbweg-tracks")
    parser.add_argument("--types", default=ON_FOOT, help=f"activity types (default: {ON_FOOT})")
    args = parser.parse_args(argv)

    api = api or sign_in()
    export_activities(api, args.out / "activities", set(args.types.split(",")))
    export_courses(api, args.out / "courses")
    print(f"\nFiles are in {args.out}")


if __name__ == "__main__":
    main()
