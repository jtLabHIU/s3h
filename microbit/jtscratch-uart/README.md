# jtScratch micro:bit (UART) program

The program that the Scratch extension **micro:bit (UART)** drives through
jtS3H. It works on micro:bit V1 and V2 and starts only the Bluetooth UART
service. The project is set to **No Pairing Required** (`"open": 1` in
`pxt.json`).

## Making the hex file

The hex file is made with the MakeCode editor (https://makecode.microbit.org/):

1. Create a new project, open **Extensions** and add **bluetooth**. When
   MakeCode asks to remove **radio**, accept: Bluetooth and radio cannot be
   used together.
2. Switch to **JavaScript**, replace everything with `main.ts` in this
   directory, and check that there are no errors.
3. Open **Project Settings** (the gear) and choose **No Pairing Required**.
4. Download the hex file and copy it to each micro:bit.

At start the micro:bit shows a diamond for half a second. It shows a check
mark when Scratch connects and a cross when Scratch disconnects.

## Protocol

jtS3H sends one line per command, `<ID> <command> [arguments...]`, in pieces of
20 bytes. Each command runs in its own fiber and is answered with
`<ID> <value>` when it finishes, or `<ID> ?<reason>` on an error. Lines
starting with `!` are events: `!b A`, `!b B`, `!b AB` (buttons), `!g <gesture>`,
`!t <pin>` (P0-P2 touched, after `tw <pin>`) and `!l` (logo touched on a V2,
after `lw`). The 3g, 6g and 8g gestures are reported after `gw <name>`, since
listening for them widens the accelerometer range.

| Command | Action or value |
|---|---|
| `hi` | program version (`jtScratch-uart 1`) |
| `t <text>`, `n <number>` | show text or a number (returns after scrolling) |
| `i <25 digits of 0/1>`, `c` | show LEDs row by row, clear the screen |
| `si <ms>` | scroll interval of `t` and `n` |
| `p <x> <y>`, `u <x> <y>`, `o <x> <y>`, `q <x> <y>` | plot, unplot, toggle, point (0/1) |
| `bg <value> <high>` | bar graph |
| `br <0-255>`, `gb` | set and get the brightness |
| `ba A\|B\|AB` | button pressed (0/1) |
| `ig <gesture>` | is the gesture (0/1) |
| `ac x\|y\|z\|s`, `ro p\|r`, `ar 1\|2\|4\|8` | acceleration (mg), rotation (degrees), accelerometer range (g) |
| `ll`, `sl`, `tm` | light level, sound level (V2), temperature (°C) |
| `lg`, `lw` | logo pressed (V2), report logo touches |
| `tc <pin>`, `tw <pin>` | pin P0-P2 touched (0/1), report its touches |
| `gw 3g\|6g\|8g` | report a high-g gesture |
| `hd`, `mf x\|y\|z\|s`, `cc` | compass heading, magnetic force (µT), calibrate the compass |
| `pt <Hz> <ms>`, `rt <Hz>`, `rs <ms>`, `ms` | play a tone, ring a tone, rest, stop all sounds |
| `vo <0-255>`, `tp <bpm>` | volume, tempo |
| `ml <0-19>`, `se <0-9>`, `sp 0\|1` | start a built-in melody, play a sound expression (V2), built-in speaker (V2) |
| `dw <pin> <0/1>`, `dr <pin>`, `pl <pin> 0\|1\|2` | digital write and read, pull none/up/down (P0-P16, P19, P20) |
| `aw <pin> <0-1023>`, `ad <pin>`, `ap <pin> <µs>` | analog write and read, analog period (P0-P4, P10) |
| `sv <pin> <degrees>`, `sw <pin> <µs>` | servo angle, servo pulse (P0-P4, P10) |
| `dn` | device name |

Melodies (`ml`): 0 dadadadum, 1 entertainer, 2 prelude, 3 ode, 4 nyan,
5 ringtone, 6 funk, 7 blues, 8 birthday, 9 wedding, 10 funeral, 11 punchline,
12 baddy, 13 chase, 14 ba ding, 15 wawawawaa, 16 jump up, 17 jump down,
18 power up, 19 power down. Sound expressions (`se`): 0 giggle, 1 happy,
2 hello, 3 mysterious, 4 sad, 5 slide, 6 soaring, 7 spring, 8 twinkle, 9 yawn.
