# 丸橋塾 教材棚（PWA）

GitHub Pages で公開する、オフラインでも使える教材アプリ。
iPhone / iPad / Fire タブレット / Android で「ホーム画面に追加」して使う。

## しくみ
- `index.html` + `app/` … アプリ本体。`sw.js` … Service Worker（オフライン用）。
- `content/<id>/` … 教材1つ = フォルダ1つ。`index.html` と画像など、`meta.json`（題名・分類）。
- `catalog.json` … 目録。`tools/build.py` が作る（手で書かない）。ファイルごとの sha256 を持ち、
  アプリは変わったファイルだけダウンロードする。
- `catalog-config.json` … 分類（カテゴリ）の一覧と、直下のクイズ HTML（rootItems）。
- `vendor/` … CDN ライブラリのローカル写し（KaTeX, jsPDF）。build.py が HTML の CDN URL をここに書きかえる。
  新しいライブラリを使う教材を入れたら、npm から写して `tools/build.py` の `VENDOR_MAP` に1行足す。

## アーティファクトを教材に加える手順
1. `claude-artifacts` の `read_file`（`paths` に `index.html` と画像などを全部）で保存する。
   1回 4MB・32ファイルまでなので分けて呼ぶ。保存先は結果に出るフォルダ。
2. `python3 tools/import_artifact.py <保存フォルダ> <id> --category <分類> --title "題名" --desc "単元" --source <アーティファクトURL>`
   - 分類: su-c1〜3（数演 中1〜3）/ ri-c1〜3（中理 中1〜3）/ shindan-math / english-print / quiz / other
   - 15MB を超えるもの（プリント棚など）は自動で「大きい」扱い（端末ごとに手動ダウンロード）。`--big` で強制。
3. 同じ id でもう一度実行すると中身を入れかえる（生徒の端末には差分だけ届く）。
4. commit → main にマージすると GitHub Pages に出て、生徒のアプリが次に開いた時に自動で更新。
   （main への push で `.github/workflows/catalog.yml` が catalog.json を作り直す）

## 注意
- `pack/*.json` / `pack/*.wasm` に画像をまとめたプリント棚（診断プリント棚の中1、英語診断プリント棚）は、
  1ファイルが 4MB を超えるものがあり read_file で取れない。未取りこみ。
- Google Fonts はオンラインで1度開いた時にだけ保存される。オフラインで無ければ端末の字で表示。
- 動作確認: `python3 -m http.server` を立てて Playwright で開き、`context.setOffline(true)` で確かめる。
