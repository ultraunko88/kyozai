#!/usr/bin/env python3
"""アーティファクトのファイルを content/<id>/ に入れる。

  python3 tools/import_artifact.py <保存したフォルダ> <id> --category science \
      --title "天気図記号の読み方" --desc "中2" --source https://claude.ai/artifact/XXXX

<保存したフォルダ> は claude-artifacts の read_file(paths=[...]) で保存された
フォルダ（index.html や img/ が入っている所）。
すでに同じ id があれば中身を入れかえる（meta.json の added は残す）。
最後に tools/build.py を実行して catalog.json を作り直す。
"""
import argparse
import json
import os
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("id", help="英小文字・数字・ハイフン（例: sci-weather-symbols）")
    ap.add_argument("--category", required=True)
    ap.add_argument("--title")
    ap.add_argument("--desc", default="")
    ap.add_argument("--order", type=int)
    ap.add_argument("--source", default="", help="元のアーティファクトの URL")
    ap.add_argument("--big", action="store_true", help="大きいので自動ダウンロードしない")
    a = ap.parse_args()

    if not all(c.isalnum() and c.isascii() or c in "-_" for c in a.id):
        sys.exit("id は英数字とハイフンだけにしてください")
    if not os.path.exists(os.path.join(a.src, "index.html")):
        sys.exit(f"{a.src} に index.html がありません")
    dst = os.path.join(ROOT, "content", a.id)
    meta = {}
    if os.path.exists(os.path.join(dst, "meta.json")):
        with open(os.path.join(dst, "meta.json"), encoding="utf-8") as f:
            meta = json.load(f)
        shutil.rmtree(dst)
    shutil.copytree(a.src, dst, ignore=shutil.ignore_patterns(".*", "meta.json"))
    meta.update({k: v for k, v in {
        "title": a.title, "category": a.category, "desc": a.desc, "order": a.order,
        "source": a.source, "big": True if a.big else None,
    }.items() if v not in (None, "")})
    with open(os.path.join(dst, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print(f"content/{a.id}/ に入れました")
    subprocess.run([sys.executable, os.path.join(ROOT, "tools", "build.py")], check=True)


if __name__ == "__main__":
    main()
