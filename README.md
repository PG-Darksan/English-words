# 入試英単語 (English-words)

大学入試向けの英単語・熟語・群動詞（計11,009件）を、学習カード・聞き流し・4択テスト・単語一覧・復習の5画面で学べる静的Webアプリです。

## 公開ページ (GitHub Pages)

- https://pg-darksan.github.io/English-words/

## 収録語彙

| 種類 | 基礎 | 標準 | 発展 | 難関 | 計 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 単語 | 2,000 | 2,500 | 2,500 | 3,000 | 10,000 |
| 熟語 | 51 | 89 | 281 | 88 | 509 |
| 群動詞 | 68 | 159 | 205 | 68 | 500 |
| 計 | 2,119 | 2,748 | 2,986 | 3,156 | 11,009 |

## ローカルでの起動方法

- **直接開く（サーバー不要）**: `dist/index.html` をブラウザーで開くか、Windowsでは `open-eijuku.cmd` をダブルクリックします。
- **開発用HTTPサーバーで開く**:

```powershell
node preview.mjs
```

既定のURLは `http://127.0.0.1:4173/` です。

## ファイル構成

- `dist/index.html` — 学習画面・メニュー・主要機能のマークアップ
- `dist/styles.css` — レイアウト・配色・レスポンシブスタイル
- `dist/app.js` — データ読み込み・画面切り替え・学習カード・単語一覧・学習記録・共通音声読み上げ
- `dist/listening.js` — 聞き流しの範囲設定・連続再生・停止と再開
- `dist/quiz.js` — 4択テストの出題・採点・誤答記録と復習
- `dist/about.html` — 語彙の選定基準・出典・利用条件
- `dist/data/` — 語彙データ（`words.json` / `words.js` / `expressions.js`）および CMU辞書ライセンス
- `open-eijuku.cmd` — Windows用ランチャー
- `preview.mjs` — 開発用HTTPサーバー
- `scripts/` — 語彙データ再生成スクリプトと手順書（`scripts/README.md`）

## 出典・ライセンス

収録データの出典と利用条件（EJDict-hand, CEFR-J, Octanove C1/C2, NGSL/NAWL, CMU Pronouncing Dictionary, Tatoeba）については [dist/about.html](dist/about.html) および [dist/data/cmudict-LICENSE.txt](dist/data/cmudict-LICENSE.txt) を参照してください。
