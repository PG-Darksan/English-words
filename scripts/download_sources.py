#!/usr/bin/env python3
"""Download open-source vocabulary, pronunciation, frequency, and Tatoeba datasets into raw_data/."""

from __future__ import annotations

import concurrent.futures
import os
import string
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = ROOT / "raw_data"

FILES = {
    "cefrj-vocabulary-profile-1.5.csv": "https://raw.githubusercontent.com/openlanguageprofiles/olp-en-cefrj/master/cefrj-vocabulary-profile-1.5.csv",
    "octanove-vocabulary-profile-c1c2-1.0.csv": "https://raw.githubusercontent.com/openlanguageprofiles/olp-en-cefrj/master/octanove-vocabulary-profile-c1c2-1.0.csv",
    "cmudict.dict": "https://raw.githubusercontent.com/cmusphinx/cmudict/master/cmudict.dict",
    "cmudict-LICENSE.txt": "https://raw.githubusercontent.com/cmusphinx/cmudict/master/LICENSE",
    "NGSL-1.01.csv": "https://raw.githubusercontent.com/koba-ninkigumi/ngsl/master/NGSL-1.01.csv",
    "NGSL-1.01_en_ja.csv": "https://raw.githubusercontent.com/koba-ninkigumi/ngsl/master/NGSL-1.01_en_ja.csv",
    "NAWL-1.0.csv": "https://raw.githubusercontent.com/koba-ninkigumi/ngsl/master/NAWL-1.0.csv",
    "NAWL-1.0_en_ja.csv": "https://raw.githubusercontent.com/koba-ninkigumi/ngsl/master/NAWL-1.0_en_ja.csv",
    "TSL-1.1_en.csv": "https://raw.githubusercontent.com/koba-ninkigumi/ngsl/master/TSL-1.1_en.csv",
    "BSL-1.01.txt": "https://raw.githubusercontent.com/koba-ninkigumi/ngsl/master/BSL-1.01.txt",
    "en_50k.txt": "https://raw.githubusercontent.com/hermitdave/FrequencyWords/master/content/2018/en/en_50k.txt",
    "eng_sentences_detailed.tsv.bz2": "https://downloads.tatoeba.org/exports/per_language/eng/eng_sentences_detailed.tsv.bz2",
    "jpn_sentences_detailed.tsv.bz2": "https://downloads.tatoeba.org/exports/per_language/jpn/jpn_sentences_detailed.tsv.bz2",
    "eng-jpn_links.tsv.bz2": "https://downloads.tatoeba.org/exports/per_language/eng/eng-jpn_links.tsv.bz2",
}

for ch in string.ascii_lowercase:
    FILES[f"ejdict/{ch}.txt"] = f"https://raw.githubusercontent.com/kujirahand/EJDict/master/src/{ch}.txt"


def download_one(rel_path: str, url: str) -> tuple[str, int, str | None]:
    dest = RAW_DIR / rel_path
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size > 0:
        return (rel_path, dest.stat().st_size, None)
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "eijuku-vocab-builder/1.0"})
        with urllib.request.urlopen(req, timeout=120) as resp:
            data = resp.read()
        dest.write_bytes(data)
        return (rel_path, len(data), None)
    except Exception as exc:
        return (rel_path, 0, str(exc))


def main() -> int:
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    errors = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        futures = [pool.submit(download_one, rel, url) for rel, url in FILES.items()]
        for fut in concurrent.futures.as_completed(futures):
            rel, size, err = fut.result()
            if err:
                print(f"FAIL {rel}: {err}", file=sys.stderr)
                errors.append((rel, err))
            else:
                print(f"OK   {rel} ({size:,} bytes)")
    if errors:
        print(f"Completed with {len(errors)} error(s).", file=sys.stderr)
        return 1
    print("All sources downloaded successfully.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
