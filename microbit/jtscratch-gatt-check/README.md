# micro:bit (GATT) 確認用プログラム

Scratchの拡張機能 **micro:bit (GATT)** のブロックを、micro:bit V2の実機で確かめるためのMakeCodeプログラムです。
標準のBluetoothサービス（LED・ボタン・加速度・磁力計・温度・端子）をすべて開始し、micro:bit自身の読み取りを
イベントでScratchに送ります。Scratch側は、s3hの `tests/jtV2microbit-gatt-check.sb3` を使います。

V1では、サービスを3つ以上開始するとメモリーが足りなくなる（エラー020）ため、このプログラムは動きません。

## hexの作り方

1. https://makecode.microbit.org/ で新しいプロジェクトを作り、**拡張機能** から **bluetooth** を追加します。
   **radio**（無線）を外すか聞かれたら、外します。
2. **JavaScript** の画面に切り替え、中身をすべて `main.ts` に置き換えます。画面の下の「問題」が0件であることを確かめます。
3. **プロジェクトの設定**（歯車）を開き、**No Pairing Required** を選びます。
4. ダウンロードしたhexをmicro:bitに書き込みます。

起動すると◇が0.5秒表示され、Scratchが接続すると✓を、接続を切ると×を表示します。

## イベント

| ID | 向き | 値 |
|---|---|---|
| 9001 | Scratch → micro:bit | 任意の値。受け取ると9000を送り返す |
| 9000 | micro:bit → Scratch | 9001で受け取った値＋1 |
| 9002 | micro:bit → Scratch | ロゴに触れた回数 |
| 9003 | micro:bit → Scratch | micro:bitが判定したジェスチャー。1 ゆさぶり、2 ロゴが上、3 ロゴが下、4 画面が上、5 画面が下、6 左に傾けた、7 右に傾けた、8 落とした（Scratchのメニューの順） |
| 9007 | Scratch → micro:bit | 任意の値。受け取ると9004・9005・9006を送り返す |
| 9004・9005・9006 | micro:bit → Scratch | 9007を受け取ったときのピッチ・ロール（`input.rotation`）と温度。イベントの値は0～65535のため、1000を足して送る |
