# hexファイルに含まれるソフトウェアとライセンス

`jtscratch-gatt-v1.hex` と `jtscratch-gatt-v2.hex` は、このフォルダーのプログラム（`main-v1.ts`・`main.ts`）を
MakeCodeでコンパイルしたものです。どちらもV1・V2両用のユニバーサルhexで、hexには、プログラムのほかに、MakeCodeとmicro:bitのランタイムが含まれます。
プログラム自体はjtS3Hと同じMITライセンスです（リポジトリの `LICENSE`）。

| hex | 作ったエディター | ランタイム |
|---|---|---|
| `jtscratch-gatt-v1.hex`（`main-v1.ts`） | makecode.microbit.org 9.0.13（Microsoft MakeCode 13.0.10） | microbit（microbit-dal）v2.2.0-rc6、codal-microbit-v2 v0.3.5 |
| `jtscratch-gatt-v2.hex`（`main.ts`） | makecode.microbit.org 9.0.13（Microsoft MakeCode 13.0.10） | microbit（microbit-dal）v2.2.0-rc6、codal-microbit-v2 v0.3.5 |

## 含まれるソフトウェア

ライセンスの原文は `licenses/` にあります（各リポジトリの原文をそのまま写したものです）。

| ソフトウェア | 著作権者 | ライセンス | 原文 |
|---|---|---|---|
| pxt-microbit（MakeCodeのmicro:bit用ランタイム） | Microsoft Corporation | MIT | `licenses/pxt-microbit-LICENSE.txt`、`licenses/pxt-microbit-THIRD-PARTY-NOTICES.txt` |
| pxt-common-packages | Microsoft Corporation | MIT | `licenses/pxt-common-packages-LICENSE.txt` |
| codal-core、codal-nrf52、codal-microbit-v2（V2のランタイム） | Lancaster University | MIT | `licenses/codal-LICENSE.txt` |
| codal-microbit-nrf5sdk（V2のランタイムが使うNordicのSDKの一部） | Nordic Semiconductor ASA ほか | Nordicのライセンス（5条項）、SEGGERのライセンス、MIT | `licenses/codal-microbit-nrf5sdk-LICENCE.txt` |
| microbit-dal（V1のランタイム） | British Broadcasting Corporation | MIT | `licenses/microbit-dal-LICENSE.txt` |
| mbed-classic（V1のランタイムが使うmbed） | ARM Limited | Apache-2.0 | `licenses/Apache-2.0.txt` |
| nrf51-sdk（V1のランタイムが使うNordicのSDKの一部） | Nordic Semiconductor ASA、ARM Limited | NordicのBSD風のライセンス、Apache-2.0 | `licenses/nrf51-sdk-LICENSE.txt`、`licenses/nrf51-sdk-BSD-3clause-Nordic.txt`、`licenses/Apache-2.0.txt` |
| SoftDevice（Bluetoothの基盤。V1はS110、V2はS113） | Nordic Semiconductor ASA | Nordicのライセンス | 下の注を参照 |

## Nordic Semiconductorのソフトウェアについての注意

NordicのSDKのライセンス（`licenses/codal-microbit-nrf5sdk-LICENCE.txt`）は、Nordicの集積回路（micro:bitのチップは
NordicのnRF51822・nRF52833）とともに使う場合に限って利用を認めています。バイナリで提供された部分の
リバースエンジニアリング・逆コンパイル・改変・逆アセンブルは禁じられています。hexファイルはmicro:bitへの書き込みだけに使ってください。

SoftDeviceのバイナリに付くライセンスの原文は、公開されているmicro:bitのランタイムのリポジトリでは
見つけられませんでした。Nordicのライセンスの条件（上記）に従って扱います。
