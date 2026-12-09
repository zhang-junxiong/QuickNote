"""Rebuild QuickNote's Windows x64 OCR engine from the archives pinned in its payload lock.

Maintainers: start a VS 2022 x64 Native Tools shell with CMake, Ninja and Python 3.12+.
Run: python scripts/rebuild-ocr-engine.py D:/QuickNote-OCR-build/new-build
The work directory must be new. Use a neutral path: the C++ compiler embeds some
source locations in diagnostic strings. The result is build-tess/bin/tesseract.exe.
Audit it with dumpbin /dependents and run the installer OCR smoke tests before
replacing the vendored binary and updating its digest. Changing the toolchain,
build path or timestamp can change its binary hash. Normal app builds only run
prepare-ocr.py and need neither a compiler for OCR nor network access.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tarfile
import urllib.request


def build(work):
    if os.name != "nt" or os.environ.get("VSCMD_ARG_TGT_ARCH", "").lower() != "x64":
        raise ValueError("run in a Visual Studio x64 Native Tools shell")
    source_lock = json.loads(Path(__file__).with_name("ocr-payload.lock.json").read_text(encoding="utf-8"))["sources"]
    work.mkdir(parents=True, exist_ok=False)
    prefix = (work / "prefix").as_posix()
    lib = prefix + "/lib"
    opts = {
        "zlib": ["ZLIB_BUILD_TESTING=OFF", "ZLIB_BUILD_SHARED=OFF", "ZLIB_BUILD_STATIC=ON"],
        "jpeg": ["ENABLE_SHARED=OFF", "ENABLE_STATIC=ON", "WITH_SIMD=OFF", "WITH_TURBOJPEG=OFF", "WITH_CRT_DLL=OFF",
                 "WITH_TESTS=OFF", "WITH_TOOLS=OFF"],
        "png": ["PNG_SHARED=OFF", "PNG_STATIC=ON", "PNG_TESTS=OFF", "PNG_TOOLS=OFF", "PNG_EXECUTABLES=OFF",
                "PNG_HARDWARE_OPTIMIZATIONS=OFF"],
        "lept": ["SW_BUILD=OFF", "BUILD_PROG=OFF", "ENABLE_PNG=ON", "ENABLE_JPEG=ON", "ENABLE_ZLIB=ON",
                 "ENABLE_WEBP=OFF", "ENABLE_TIFF=OFF", "ENABLE_GIF=OFF", "ENABLE_OPENJPEG=OFF", "STRICT_CONF=ON"],
        "tess": ["DISABLE_TIFF=ON", "DISABLE_ARCHIVE=ON", "DISABLE_CURL=ON", "BUILD_TRAINING_TOOLS=OFF",
                 "ENABLE_NATIVE=OFF", "GRAPHICS_DISABLED=ON", "DISABLED_LEGACY_ENGINE=ON", "BUILD_TESTS=OFF",
                 "ENABLE_UNITY_BUILD=ON", "ENABLE_CCACHE=OFF"],
    }
    env = {**os.environ, "SOURCE_DATE_EPOCH": "1767225600", "VSLANG": "1033"}
    for name, options in opts.items():
        record = source_lock[name]
        archive = work / (name + ".tgz")
        urllib.request.urlretrieve(record["archive"], archive)
        with archive.open("rb") as reader:
            if hashlib.file_digest(reader, "sha256").hexdigest() != record["sha256"]:
                raise ValueError(f"upstream archive digest mismatch: {name}")
        with tarfile.open(archive) as files:
            first = files.getmembers()[0].name
            files.extractall(work, filter="data")
        (work / first).rename(work / name)
        if name in ("lept", "tess"):
            options += [f"PNG_LIBRARY_RELEASE={lib}/libpng16_static.lib", f"JPEG_LIBRARY_RELEASE={lib}/jpeg-static.lib"]
        build_dir = "build-" + name
        flags = ["CMAKE_BUILD_TYPE=Release", f"ZLIB_LIBRARY_RELEASE={lib}/libzs.lib", "CMAKE_POLICY_DEFAULT_CMP0091=NEW",
                 "CMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded", "CMAKE_EXE_LINKER_FLAGS=/Brepro", "BUILD_SHARED_LIBS=OFF",
                 "CMAKE_INSTALL_PREFIX=" + prefix, "CMAKE_PREFIX_PATH=" + prefix, *options]
        subprocess.run(["cmake", "-S", name, "-B", build_dir, "-G", "Ninja", *["-D" + flag for flag in flags]],
                       cwd=work, env=env, check=True)
        target = "tesseract" if name == "tess" else "install"
        subprocess.run(["cmake", "--build", build_dir, "--parallel", "10", "--target", target],
                       cwd=work, env=env, check=True)
    print(work / "build-tess/bin/tesseract.exe")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("work", type=Path)
    build(parser.parse_args().work.absolute())
