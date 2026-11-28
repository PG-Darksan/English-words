# 語彙データ再生成手順

配布済みの11,009件（単語10,000件・熟語509件・群動詞500件）をそのまま利用する場合は、`dist/data/` 内のファイルをそのまま使用してください。

## 単語データを再生成する

### 1. 元データの取得

プロジェクト直下で以下のコマンドを実行すると、必要なオープンソースデータが `raw_data/` にダウンロードされます。

```powershell
python scripts/download_sources.py
```

取得する元データと配置先（すべて `raw_data/` 配下）：

| ファイル | 取得元 |
| --- | --- |
| `ejdict/a.txt` 〜 `ejdict/z.txt` | EJDict-hand (`kujirahand/EJDict`, Public Domain) |
| `cefrj-vocabulary-profile-1.5.csv` | CEFR-J Vocabulary Profile 1.5 (`openlanguageprofiles/olp-en-cefrj`) |
| `octanove-vocabulary-profile-c1c2-1.0.csv` | Octanove C1/C2 1.0 (`openlanguageprofiles/olp-en-cefrj`, CC BY-SA 4.0) |
| `NGSL-1.01.csv`, `NGSL-1.01_en_ja.csv` | NGSL 1.01 (CC BY-SA 4.0) |
| `NAWL-1.0.csv`, `NAWL-1.0_en_ja.csv`, `TSL-1.1_en.csv`, `BSL-1.01.txt` | NAWL / TSL / BSL |
| `en_50k.txt` | FrequencyWords (`hermitdave/FrequencyWords`) |
| `cmudict.dict`, `cmudict-LICENSE.txt` | CMU Pronouncing Dictionary (`cmusphinx/cmudict`) |
| `eng_sentences_detailed.tsv.bz2`, `jpn_sentences_detailed.tsv.bz2`, `eng-jpn_links.tsv.bz2` | Tatoeba Exports (`downloads.tatoeba.org`, CC BY 2.0 FR) |

### 2. 単語データの生成

```powershell
python scripts/build_vocabulary.py dist/data/words.json --offline-script
```

- `dist/data/words.json`: HTTP配信用 JSON 配列（10,000件）
- `dist/data/words.js`: ローカルファイル直接起動用（`globalThis.EIJUKU_WORDS` に代入）
- `dist/data/cmudict-LICENSE.txt`: CMU辞書のライセンスファイル

※ 最新の上流データ（特に Tatoeba）から再生成した場合、収録語・例文・和訳が配布版から変化することがあります。

## 熟語・群動詞データを更新する

`dist/data/expressions.js` の `globalThis.EIJUKU_EXPRESSIONS` 配列を編集します。編集後は全11,009件の識別子（NFKC正規化＋英語ロケール小文字）が重複しないことを確認してください。
