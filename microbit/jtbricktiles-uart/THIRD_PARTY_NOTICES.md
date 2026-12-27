# hexファイルに含まれるソフトウェアとライセンス

`jtbricktiles-uart-v1.hex` と `jtbricktiles-uart-v2.hex` は、このフォルダーのプログラム（`main-v1.ts`・`main.ts`）を
MakeCodeでコンパイルしたものです。hexには、プログラムのほかに、MakeCodeとmicro:bitのランタイムが含まれます。
プログラム自体はjtS3Hと同じMITライセンスです（リポジトリの `LICENSE`）。

| hex | 作ったエディター | ランタイム |
|---|---|---|
| `jtbricktiles-uart-v1.hex`（`main-v1.ts`。V1・V2両用のユニバーサルhex） | makecode.microbit.org 4.0.24（Microsoft MakeCode 7.0.20） | microbit（microbit-dal）v2.2.0-rc6、codal-microbit-v2 v0.2.35 |
| `jtbricktiles-uart-v2.hex`（`main.ts`。V2専用） | makecode.microbit.org 7.0.61（Microsoft MakeCode 11.1.14） | codal-microbit-v2 v0.2.68 |

V2用をv7で作るのは、codal-microbit-v2 v0.3系（MakeCode v8以降）では、Bluetoothと音楽を一緒に使うと
micro:bitが070で止まる不具合があるためです（pxt-microbitのissue 6629、codal-microbit-v2のissue 506）。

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
| SoftDevice S110 8.0.0（V1のBluetoothの基盤） | Nordic Semiconductor ASA | S110/S120/S130 License Agreement（改変しないバイナリの再配布を認めるBSD風のライセンス） | `licenses/nRF51822-softdevice_nrf51822_licence_agreement.txt`（下の注を参照） |
| SoftDevice S113 7.0.1（V2のBluetoothの基盤） | Nordic Semiconductor ASA | Nordicのライセンス（5条項） | `licenses/s113_nrf52_7.0.1_licence-agreement.txt` |

## Nordic Semiconductorのソフトウェアについての注意

NordicのSDKのライセンス（`licenses/codal-microbit-nrf5sdk-LICENCE.txt`）とS113のライセンスは、Nordicの集積回路
（micro:bitのチップはNordicのnRF51822・nRF52833）とともに使う場合に限って利用を認めています。S110のライセンスを含め、
いずれもバイナリで提供された部分のリバースエンジニアリング・逆コンパイル・逆アセンブルを禁じており、S110・S113は改変も禁じています。
hexファイルはmicro:bitへの書き込みだけに使い、hexの中のSoftDeviceを取り出したり変えたりしないでください。

### SoftDeviceのライセンスの原文

hexに含まれるSoftDeviceは、V1の部分がS110 8.0.0、V2の部分がS113 7.0.1です（`jtbricktiles-uart-v2.hex` はV2専用のため、S113だけを含みます）。
Nordicが配布するSoftDeviceのhexと、バイト単位で一致することを確かめました。

- **S113 7.0.1**：NordicのnRF5 SDK 16.0.0に含まれる `components/softdevice/s113/hex/s113_nrf52_7.0.1_licence-agreement.txt` を
  そのまま写しました。
- **S110 8.0.0**：micro:bit V1のランタイム（microbit-dal）が使うBLEのライブラリ
  （https://github.com/lancaster-university/nRF51822 。mbedのnRF51822を元にしたもの）に付くライセンス
  （`softdevice_nrf51822_licence_agreement.txt`）に従って扱います。このライセンスは、改変しないバイナリの再配布を、
  著作権表示と免責事項を文書に載せることを条件に認めています。S110のhex自体は、V1のビルドに使うyottaのターゲット
  （https://github.com/lancaster-university/yotta-target-bbc-microbit-classic-gcc ）にあり、そこにはライセンスの文書がありません。
- S110 8.0.0の公開時のライセンス（NordicのnRF51 SDK 10.0.0に含まれる `s110_nrf51_8.0.0_licence-agreement.txt`）は、
  ライセンシーの製品に組み込んだ形での配布だけを認めるものでした。jtS3Hでは、mbed向けに後から出された上記のライセンスに
  従って扱うことに決めています。
