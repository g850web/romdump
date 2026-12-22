# G850 RomDump Web — ブラウザで ROM を吸い出す

[English](README_en.md)

PC-G850 系・PC-E200 系・PC-G800 系のポケコンの内蔵 ROM を、11 ピンの SIO（シリアル）で PC に取り出し、ROM ファイルにする Web アプリです。Windows アプリ [G850RomDump](https://github.com/litchi-gh/pc-g850_tools/tree/main/RomDump) を TypeScript に移したもので、手順と検査は同じです。

**サイト：<https://g850web.github.io/romdump/>**

**本体で打つのは `MON` `USER0400` `R` `G100` の 4 つだけです。** あとは待てば、全部の頁と base が PC に届きます（「おまかせ」）。画面の「次にすること」に、そのとき本体と PC ですることが出ます。

## 実機ではまだ確かめていません

この Web 版は、実機の 11 ピンでの送り受けを試していません。確かめたのは次のところまでです。

| 確かめたこと | 方法 |
|---|---|
| 補助プログラム（おまかせ・1 頁ずつ）が、全機種で Windows 版と 1 バイトも違わないこと | 自動テスト（`tests/helper.test.ts`。Windows 版で作った期待値と比べる） |
| 受け取りの検査、頁の判定、2 回の一致、ROM ファイルと g800 用ファイルの組み立て | 自動テスト（`tests/session.test.ts`。Windows 版のテストを移したもの） |
| 接続、補助プログラムの送信、受け取り、ROM ファイルのダウンロード、開き直したときの読み直し、消す前のダウンロードからの戻し、英語の表示 | Chrome での画面のテスト（`tests/e2e_test.py`。ポートの代わりにテスト用の口を使う） |

補助プログラムの働きそのものは、Windows 版で確かめています（[G850RomDump の README](https://github.com/litchi-gh/pc-g850_tools/tree/main/RomDump#実機ではまだ確かめていません)）。

## 用意するもの

- ポケコンと、11 ピンを PC につなぐ USB シリアルのケーブル
- PC の Chrome か Edge（Web Serial を使うため。Firefox、Safari、スマホのブラウザでは使えません）

## 使い方

1. サイトを開き、機種、速さ、フロー制御を選んで［接続］を押します。ブラウザーの一覧から、ケーブルのポートを選びます。
2. 画面の「次にすること」と左の手順のとおりに、本体と PC を操作します。
3. 全部そろったら［ROM ファイルを作る］を押します。ROM ファイルはダウンロードのフォルダに保存されます。

頁数とポートは、[ht_deko さんの記事](https://qiita.com/ht_deko/items/87cadc38c9693b8d9615)と [fu-sen さんの readrom](https://github.com/fu-sen/readrom) によります。対応機種と時間の目安は [G850RomDump の README](https://github.com/litchi-gh/pc-g850_tools/tree/main/RomDump) と同じです。

## ばらばらの ROM をまとめる

頁ごとに吸い出した ROM のファイルを、PC-G850 エミュレータで使える 1 つの ROM ファイル（`joined.rom`）にします。機種の選択や、上で受け取ったものとは関係なく使えます。

1. ページの下の［ファイルを選んでまとめる...］を押します。
2. フォルダの中のファイルを全部選びます。

読めるファイルは、g800 の形の `base.txt` と `rom00.txt`、`rom01.txt` … です。Intel HEX は `.ihx`・`.hex` も読み、バイナリの `rom00.bin` と `base.bin`、RAM 8KB の機種で 4KB ずつ吸い出した `rom00-c000.ihx`〜`rom00-f000.ihx`、`bank0.bin`、`bank1.bin` … も読みます。できるファイルは、base の 64 バイト（あれば）のあとに頁を順に並べたものです。途中の頁が抜けているときや、Intel HEX が途中で切れているときは、どのファイルかを出してまとめません。頁の数がどの機種とも違うときは、確かめてからまとめます。

## Windows 版との違い

| | Windows 版 | Web 版 |
|---|---|---|
| 受け取ったもの | 保存先のフォルダの `received` | ブラウザーの中（IndexedDB）。機種ごとに分け、開き直すと続きから使える |
| 検査で落ちたもの | `rejected` に保存 | 残さない（ログに理由が出る） |
| ROM ファイル | 保存先のフォルダ | ダウンロード |
| g800 用に書き出す | 保存先のフォルダ | 選んだフォルダ（選べないブラウザーではダウンロード） |
| 受け取ったものを消す | フォルダのファイルを消す | 消す前に、全部をまとめた `<機種>-received.txt` を保存する（保存しなければ消さない）。そのファイルを読み込めば戻る |
| フロー制御 | RS/CS、Xon/Xoff、なし | RS/CS、なし（Web Serial に Xon/Xoff がないため） |

受け取ったものも ROM ファイルも、ブラウザーと PC の外へは送りません。

## 作る

Node.js 20 以上を使います。

```sh
npm install
npm run build    # docs/app.js を作る
npm run check    # 型の検査
npm test         # 自動テスト
uv run --no-project --with playwright python tests/e2e_test.py   # Chrome での画面のテスト（build のあと）
```

`docs/` をそのまま GitHub Pages で配ります。

## ライセンス

[MIT](LICENSE)

画面の文字のフォント DotGothic16（`docs/fonts/`）は、SIL Open Font License 1.1 です（[docs/fonts/OFL.txt](docs/fonts/OFL.txt)）。
