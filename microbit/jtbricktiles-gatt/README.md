# jtBrickTiles micro:bit (GATT) プログラム

Scratchの拡張機能 **micro:bit (GATT)** で使う、micro:bitの土台のプログラムです。
拡張機能が使う標準のBluetoothサービスを開始するだけのプログラムで、書き込むだけでブロックが使えます。
自分のプログラムに処理を加えて使うこともできます（下の「プログラムに処理を加える」）。

## micro:bitへの書き込み

このフォルダーのhexファイルを、micro:bitに書き込みます（USBでつなぎ、MICROBITドライブにコピーします）。
USBハブを通すと書き込みに失敗することがあるので、PCに直接つなぎます。

- micro:bit V2：`jtbricktiles-gatt-v2.hex`。6つのサービスをすべて開始し、イベント以外のすべてのブロックが使えます。
- micro:bit V1：`jtbricktiles-gatt-v1.hex`。LEDとボタンのサービスだけを開始します（下の「micro:bit V1」）。

起動すると◇が0.5秒表示されます。V2では、Scratchが接続すると✓を、接続を切ると×を表示します。

hexに含まれるソフトウェアのライセンスは [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) にあります。

## サービスとブロック

| ブロック | サービス（MakeCodeのブロック） | V2 | V1 |
|---|---|---|---|
| 文字・数・アイコン・矢印・模様・点灯・棒グラフ・流す間隔 | `bluetooth.startLEDService()` | ○ | ○ |
| ボタン | `bluetooth.startButtonService()` | ○ | ○ |
| ジェスチャー・加速度・傾き | `bluetooth.startAccelerometerService()` | ○ | － |
| 方角・磁力・コンパスの校正 | `bluetooth.startMagnetometerService()` | ○ | － |
| 温度 | `bluetooth.startTemperatureService()` | ○ | － |
| 端子（デジタル・アナログ・サーボ） | `bluetooth.startIOPinService()` | ○ | － |
| イベントの送受信 | なし（いつでも使える） | ○ | ○ |

サービスを開始していないブロックを使うと、「micro:bitからの返答」に、そのサービスが有効でないことが表示されます。

サーボ（SG90で確認）は、micro:bitを電池で動かしていると、サーボの電源を別の5Vにしても動かないことがありました。
micro:bitをUSBで給電すると動きました（サーボの電源は、micro:bitの3Vでも別の5Vでも動きました）。
サーボの電源を別にする場合は、GNDをmicro:bitとつなぎます。

## micro:bit V1

V1では、Bluetoothのサービスを3つ以上開始するとメモリーが足りなくなり、**020** を表示して止まります。
`jtbricktiles-gatt-v1.hex`（`main-v1.ts`）は、LEDとボタンの2つだけを開始します。
ほかのブロックを使うときは、`main-v1.ts` のサービスを、使うブロックに合わせて2つまでに変えてhexを作り直します
（例：方角を使うならボタンと磁力計）。

V1用は、接続・切断のときに✓・×を表示しません。プロジェクトにイベントのハットがあるとき、切断で×を表示すると
メモリーが足りなくなり、020で止まったためです。処理を加えるときも、V1では空きメモリーがわずかなことに気をつけます。

V1では、「micro:bitからイベント [ID] を受け取ったとき」のハットを置ける数にも限りがあり、開始するサービスで変わります。
多すぎると、接続して緑の旗を押した直後に020で止まります。確かめた組み合わせでは、次のとおりでした。
ジェスチャーなど、ほかのハットの数は関係しません（ジェスチャーのハットを8つ置いても止まりませんでした）。

| 開始するサービス | 接続できたイベントのハットの数 |
| --- | --- |
| LEDとボタン（`jtbricktiles-gatt-v1.hex`） | 6つ（7つ以上は未確認） |
| 温度と端子 | 6つ（7つ以上は未確認） |
| 加速度と磁力計 | 3つ（4つで020） |

020で止まったときは、イベントのハットを減らします。同じ番号のハットは1つと数えるかなど、細かい条件は確かめていません。

### V1で方角を使う

V1はBluetoothからコンパスを校正できないため、**Scratchにつなぐ前に**micro:bit本体で校正します。
`main-v1.ts` のサービスを磁力計を含む2つにし、ボタンAで校正する処理を加えてhexを作ります（例：加速度と磁力計）。

```ts
bluetooth.startAccelerometerService()
bluetooth.startMagnetometerService()

// ボタンAで、micro:bit本体でコンパスを校正する（Scratchにつなぐ前に）
input.onButtonPressed(Button.A, function () {
    input.calibrateCompass()
})
```

1. 書き込んで◇が出たら、Scratchにつなぐ前にボタンAを押し、「TILT TO FILL SCREEN」が流れたら傾けて画面を埋めます。
2. Scratchで接続し、「コンパスが校正されている」が真になることを確かめます。

- 接続したまま校正しないでください。画面が消えて接続が切れ、そのあとしばらく、リセットしても起動しないことがありました
  （書き込み直すと戻りました）。
- 校正はリセットや電源を切っても残ります。hexを書き込み直したときは、消えたことも残ったこともあるため、
  「コンパスが校正されている」で確かめます。
- micro:bitにUSBケーブルを挿していると、方角が大きくずれます。方角を使うときは電池で動かします。

## プログラムに処理を加える

イベントのブロックを使うときなどは、MakeCodeで `main.ts`（V2）または `main-v1.ts`（V1）に処理を加えます。
イベントは、micro:bit側では `control.raiseEvent(ID, 値)` で送り、`control.onEvent(ID, 0, 処理)` で受け取ります。
Scratchの「micro:bitからイベント [ID] を受け取ったとき」は、プロジェクトにあるハットの番号を拡張機能がmicro:bitに伝えて、
そのイベントだけを受け取ります。

V2で音楽（メロディーや効果音）を加えると、MakeCode v8以降では、Bluetoothと一緒に使ったときに **070** で止まることがあります
（大元の不具合。pxt-microbitのissue 6629）。音楽を使う場合は、https://makecode.microbit.org/v7 で作ります。

```ts
// ロゴに触れたら、イベント9000を値1で送る（V2）
input.onLogoEvent(TouchButtonEvent.Pressed, function () {
    control.raiseEvent(9000, 1)
})
// Scratchからイベント9001が届いたら、その値を表示する
control.onEvent(9001, 0, function () {
    basic.showNumber(control.eventValue())
})
```

## hexファイルの作り方

`main.ts` または `main-v1.ts` を変えたときは、hexファイルを作り直します。
エディターは https://makecode.microbit.org/ （最新版）を使います。

1. 新しいプロジェクトを作り、**拡張機能** から **bluetooth** を追加します。
   **radio**（無線）を外すか聞かれたら、外します。Bluetoothと無線は同時に使えません。
2. **JavaScript** の画面に切り替え、中身をすべて `main.ts`（V2用）または `main-v1.ts`（V1用）に置き換えます。
   画面の下の「問題」が0件であることを確かめます（bluetoothを追加し忘れると、ここにエラーが出ます）。
3. **プロジェクトの設定**（歯車）を開き、**No Pairing Required** を選びます（日本語の画面でも英語で表示されます）。
   `pxt.json` にもこの設定（`"open": 1`）がありますが、新しいプロジェクトに貼り付ける場合は使われません。
4. プロジェクト名を `jtbricktiles-gatt-v2`（または `-v1`）にして保存ボタンで保存し、このフォルダーの
   `jtbricktiles-gatt-v2.hex`（または `jtbricktiles-gatt-v1.hex`）と置き換えます。
5. 歯車の「説明」に表示されるエディターとランタイムの版が変わった場合は、THIRD_PARTY_NOTICES.mdの表を直します。
