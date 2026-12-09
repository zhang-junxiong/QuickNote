"""Verify the vendored Windows OCR bundle before building QuickNote (no downloads)."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import stat
import sys

REPO = Path(__file__).resolve().parents[1]
BUNDLE = REPO / "src-tauri/resources/ocr"
LOCK = Path(__file__).with_name("ocr-payload.lock.json")


def ordinary(path):
    info = path.lstat()
    if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise ValueError(f"linked payload entry: {path}")
    if not (stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode)):
        raise ValueError(f"unsupported payload entry: {path}")
    return info


def verify(bundle):
    manifest = json.loads(LOCK.read_text(encoding="utf-8"))
    files = manifest["files"]
    required = {"tesseract.exe", "tessdata/eng.traineddata", "tessdata/chi_sim.traineddata", "licenses/NOTICE.txt"}
    if manifest["schema"] != 1 or not required.issubset(files):
        raise ValueError("incomplete OCR lock")
    ordinary(bundle)
    expected_dirs = {str(p.as_posix()) for part in files for p in Path(part).parents}
    found = set()
    def fail(error):
        raise error
    for directory, subdirs, entries in os.walk(bundle, onerror=fail):
        parent = Path(directory)
        for name in subdirs:
            path = parent / name
            ordinary(path)
            if path.relative_to(bundle).as_posix() not in expected_dirs:
                raise ValueError(f"unexpected OCR directory: {path}")
        for name in entries:
            path = parent / name
            ordinary(path)
            relative = path.relative_to(bundle).as_posix()
            if relative not in files:
                raise ValueError(f"unexpected OCR file: {relative}")
            with path.open("rb") as reader:
                digest = hashlib.sha256()
                for block in iter(lambda: reader.read(1024 * 1024), b""):
                    digest.update(block)
            if digest.hexdigest() != files[relative]:
                raise ValueError(f"OCR content hash mismatch: {relative}")
            found.add(relative)
    missing = files.keys() - found
    if missing:
        raise ValueError(f"missing OCR files: {', '.join(sorted(missing))}")
    return len(found)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--payload-dir", type=Path, default=BUNDLE, help="Inspect an extracted or installed ocr/ directory")
    try:
        count = verify(parser.parse_args().payload_dir)
    except (OSError, ValueError, KeyError) as error:
        sys.exit(f"OCR packaging check failed: {error}\nRestore src-tauri/resources/ocr and scripts/ocr-payload.lock.json from the same QuickNote revision, then retry.")
    print(f"Verified {count} offline OCR payload files.")
