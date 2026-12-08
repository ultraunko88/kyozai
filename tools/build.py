#!/usr/bin/env python3
"""教材アプリの目録 (catalog.json) を作るスクリプト。

使い方:  python3 tools/build.py

やること
  1. content/<id>/ の各フォルダを1つの教材として集める
     （meta.json があれば題名・分類・並び順をそこから読む。なければ <title> から）
  2. catalog-config.json の rootItems（リポジトリ直下の HTML）も教材として加える
  3. HTML の中の CDN の URL（KaTeX, jsPDF など）を vendor/ のローカルの写しに書きかえる
     → ネットがなくても動くようにするため
  4. 各ファイルの sha256 とサイズを書いた catalog.json を作る
     アプリはこれを見て「変わったファイルだけ」ダウンロードする

GitHub に push すると GitHub Actions がこのスクリプトを自動で実行する
(.github/workflows/catalog.yml)。
"""
import hashlib
import json
import os
import re
import sys
from datetime import date, timedelta, timezone, datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONTENT = os.path.join(ROOT, "content")
CONFIG = os.path.join(ROOT, "catalog-config.json")
CATALOG = os.path.join(ROOT, "catalog.json")
JST = timezone(timedelta(hours=9))

# CDN の URL → vendor/ のフォルダ。新しいライブラリを使う教材を入れたら、
# npm から vendor/ に写して、ここに1行足す。
VENDOR_MAP = [
    (r"https://cdnjs\.cloudflare\.com/ajax/libs/KaTeX/([\d.]+)/(.+)", "vendor/katex/{0}/{1}"),
    (r"https://cdn\.jsdelivr\.net/npm/katex@([\d.]+)/dist/(.+)", "vendor/katex/{0}/{1}"),
    (r"https://unpkg\.com/katex@([\d.]+)/dist/(.+)", "vendor/katex/{0}/{1}"),
    (r"https://cdnjs\.cloudflare\.com/ajax/libs/jspdf/([\d.]+)/(.+)", "vendor/jspdf/{0}/{1}"),
    (r"https://cdn\.jsdelivr\.net/npm/jspdf@([\d.]+)/dist/(.+)", "vendor/jspdf/{0}/{1}"),
    (r"https://unpkg\.com/jspdf@([\d.]+)/dist/(.+)", "vendor/jspdf/{0}/{1}"),
    (r"https://cdnjs\.cloudflare\.com/ajax/libs/mathjax/([\d.]+)/(.+)", "vendor/mathjax/{0}/{1}"),
    (r"https://cdn\.jsdelivr\.net/npm/mathjax@([\d.]+)/(.+)", "vendor/mathjax/{0}/{1}"),
]
# 書きかえない外部 URL（フォントは、なくても端末の字で表示できるので）
SOFT_EXTERNAL = re.compile(r"https://fonts\.(googleapis|gstatic)\.com(/|$)")
URL_IN_TAG = re.compile(r'''(<(?:script|link)\b[^>]*?\b(?:src|href)\s*=\s*["'])(https?://[^"']+)(["'])''', re.I)
SKIP_FILES = {"meta.json", ".DS_Store", "Thumbs.db"}
BIG_BYTES = 15 * 1024 * 1024  # これより大きい教材は、端末ごとに「ダウンロード」を押して入れる


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def rel(path):
    return os.path.relpath(path, ROOT).replace(os.sep, "/")


def localize_html(path, warnings):
    """HTML の CDN URL を vendor/ への相対パスに書きかえる。残った外部 URL を返す。"""
    with open(path, encoding="utf-8") as f:
        text = f.read()
    depth = rel(path).count("/")
    up = "../" * depth
    external = []

    def sub(m):
        url = m.group(2)
        if re.fullmatch(r"https?://[^/]+/?", url):  # preconnect など（ファイルではない）
            return m.group(0)
        for pat, tpl in VENDOR_MAP:
            mm = re.fullmatch(pat, url)
            if mm:
                local = tpl.format(*mm.groups())
                if os.path.exists(os.path.join(ROOT, local)):
                    return m.group(1) + up + local + m.group(3)
                warnings.append(f"{rel(path)}: vendor にない → {local}（npm から写してください）")
                break
        if not SOFT_EXTERNAL.match(url):
            warnings.append(f"{rel(path)}: 外部ファイル {url}（オフラインでは初めて開いた時に保存されたものだけ使えます）")
        external.append(url)
        return m.group(0)

    new = URL_IN_TAG.sub(sub, text)
    if new != text:
        with open(path, "w", encoding="utf-8") as f:
            f.write(new)
    return external


def title_of(html_path):
    try:
        with open(html_path, encoding="utf-8") as f:
            m = re.search(r"<title>([^<]*)</title>", f.read(), re.I)
        return m.group(1).strip() if m else None
    except OSError:
        return None


def natural_key(s):
    return [int(t) if t.isdigit() else t for t in re.split(r"(\d+)", s)]


def main():
    with open(CONFIG, encoding="utf-8") as f:
        config = json.load(f)
    old = {}
    if os.path.exists(CATALOG):
        with open(CATALOG, encoding="utf-8") as f:
            old = {it["id"]: it for it in json.load(f).get("items", [])}
    today = datetime.now(JST).date().isoformat()
    cat_ids = {c["id"] for c in config["categories"]}
    warnings, items = [], []

    def make_item(item_id, meta, entry, files):
        external = []
        for p in files:
            if p.lower().endswith(".html"):
                external += localize_html(os.path.join(ROOT, p), warnings)
        flist = [{"p": p, "s": os.path.getsize(os.path.join(ROOT, p)), "h": sha256(os.path.join(ROOT, p))[:16]} for p in sorted(files)]
        size = sum(x["s"] for x in flist)
        rev = hashlib.sha256("".join(x["p"] + x["h"] for x in flist).encode()).hexdigest()[:12]
        prev = old.get(item_id, {})
        cat = meta.get("category", "other")
        if cat not in cat_ids:
            warnings.append(f"{item_id}: 分類 '{cat}' が catalog-config.json にありません → other に入れます")
            cat = "other"
        return {
            "id": item_id,
            "title": meta.get("title") or title_of(os.path.join(ROOT, entry)) or item_id,
            "category": cat,
            "order": meta.get("order", 1000),
            "desc": meta.get("desc", ""),
            "entry": entry,
            "rev": rev,
            "size": size,
            "big": meta.get("big", size > BIG_BYTES),
            "added": prev.get("added") or meta.get("added") or today,
            "updated": prev.get("updated") if prev.get("rev") == rev else today,
            "external": sorted(set(external)),
            "files": flist,
        }

    # 1) content/<id>/
    if os.path.isdir(CONTENT):
        for item_id in sorted(os.listdir(CONTENT)):
            d = os.path.join(CONTENT, item_id)
            if not os.path.isdir(d) or item_id.startswith((".", "_")):
                continue
            meta = {}
            mp = os.path.join(d, "meta.json")
            if os.path.exists(mp):
                with open(mp, encoding="utf-8") as f:
                    meta = json.load(f)
            if meta.get("hidden"):
                continue
            entry = rel(os.path.join(d, meta.get("entry", "index.html")))
            if not os.path.exists(os.path.join(ROOT, entry)):
                warnings.append(f"{item_id}: {entry} がありません（とばします）")
                continue
            files = []
            for base, dirs, names in os.walk(d):
                dirs[:] = [x for x in dirs if not x.startswith(".")]
                files += [rel(os.path.join(base, n)) for n in names if n not in SKIP_FILES and not n.startswith(".")]
            items.append(make_item(item_id, meta, entry, files))

    # 2) リポジトリ直下の HTML（前からあるクイズなど）
    for ri in config.get("rootItems", []):
        if not os.path.exists(os.path.join(ROOT, ri["entry"])):
            warnings.append(f"{ri['id']}: {ri['entry']} がありません")
            continue
        items.append(make_item(ri["id"], ri, ri["entry"], [ri["entry"]] + ri.get("files", [])))

    items.sort(key=lambda it: (it["order"], natural_key(it["desc"] + " " + it["title"])))
    catalog = {
        "appTitle": config.get("appTitle", "教材アプリ"),
        "categories": config["categories"],
        "items": items,
    }
    text = json.dumps(catalog, ensure_ascii=False, separators=(",", ":"))
    oldtext = open(CATALOG, encoding="utf-8").read() if os.path.exists(CATALOG) else ""
    if text != oldtext:
        with open(CATALOG, "w", encoding="utf-8") as f:
            f.write(text)
    total = sum(it["size"] for it in items)
    print(f"教材 {len(items)} 件, 合計 {total / 1024 / 1024:.1f} MB → catalog.json" + ("" if text != oldtext else "（変更なし）"))
    for w in warnings:
        print("  注意:", w)
    return 0


if __name__ == "__main__":
    sys.exit(main())
