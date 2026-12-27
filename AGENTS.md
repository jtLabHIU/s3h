# s3h Development Guide

s3h（jtS3H）は、[jtBrickTiles](https://github.com/jtLabHIU/jtBrickTiles) の環境で使う、Scratchのヘルパーアプリです。
ブラウザやScratch Desktopだけでは扱えないデバイスと通信します。動作の詳細は [README.md](README.md) にあります。

コミットの確認、記録、引き継ぎなどの共通の決まりは、jtBrickTilesの `AGENTS.md` に従います。
作業の記録も、jtBrickTilesの `records/` に書きます。

## 責務

- デバイスなどとの通信：micro:bit（Bluetooth）、Tello（UDP）、PC間のMesh（TCP）、Wi-Fiの切り替え。
- 外部アプリ（WiFiManager、ffplay）の準備と、配布フォルダーの検証・組み立て。
- `microbit/`：Bluetoothで使うmicro:bitのプログラムとhexファイル。

### 拡張機能との分担

拡張機能は、scratch-editorにあります。値の意味の解釈は拡張機能で行い、s3hは通信の都合による処理だけを行います。

- micro:bit：値は16進数の文字列のまま中継します。s3hが行うのは、UARTの行の区切り、番号による命令と返答の対応付け、20バイトずつの分割、
  イベントの保存、止まった接続のつなぎ直しです。V1の命令の間隔やジェスチャーの判定は、拡張機能で行います。
- Tello：返答による成否の判定、命令の順番とタイムアウト、SDK 1.3にない命令を断る処理は、安全に関わるためs3hで行います。
- Mesh：メッセージを中継します。変数やブロードキャストへの反映は、拡張機能で行います。

バージョン3では、micro:bitの要求の形式を変えません。s3hをBLEの中継だけに減らすかは、バージョン4で検討します。

## 守ること

- WebSocketは127.0.0.1だけで待ち受け、Scratch Desktopとlocalhostのeditor以外のページを断ります。
- 飛行中のTelloの制御を失わせる変更をしません。接続の確認（`isAlive`）では、接続を切りません。
- Wi-Fiのパスワードと、中継するMeshのメッセージを、ログに出しません。
- nobleは専用のプロセス（`src/ble/jtDevBLE.js`）だけで読み込みます。異常終了しても、ほかの機能を止めないためです。

## 依存関係とパッケージ

- Electronとelectron-builderは、Scratch Desktopと同じバージョンにします。更新のときは、両方の指定と動作を確認します。
- 依存関係は、jtBrickTilesの `jtBrickTiles install` で準備します。`--omit=optional` を付け、nobleのHCI用のoptional依存関係を導入しません。
- 配布物にはASARを使わず、展開されたフォルダーの形で生成します。
- `packages/`、`asset/` の実行ファイル、`jtS3H-win32-x64/` は、コミットしません。

## テスト

- s3hを変更したら、コミット前にWindows側のNode.jsで `npm test` を実行します。WSLからは、s3hのディレクトリで次のように実行します。
  `cmd.exe /c "npm test"`
- パッケージ作成や外部アプリの処理、`microbit/jtbricktiles-uart/make_v1.py` を変えたときは、WSLでPythonのテストも実行します。
  `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -v`
- 実機の確認用のプロジェクト（`tests/*.sb3`）は、`tests/make_*.py` で作ります。sb3は直接編集せず、スクリプトを直して作り直します。

## micro:bitのプログラム

- `main.ts` を変えたときは、各フォルダーのREADMEの手順でhexファイルを作り直します。使うMakeCodeの版も、READMEの指定に従います。
- hexファイルに含まれるソフトウェアが変わった場合は、`THIRD_PARTY_NOTICES.md` も直します。

## 削除した仕組み

- 旧mBlock向けのBLE/RESTの仕組み（`jtDevREST.js` と、`startup.js` の `mblock_mod` の分岐）は削除しました。
  必要になった場合は、ユーザーの依頼を受けて、今のBLEホストの上に改めて実装し直します。
