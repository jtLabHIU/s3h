# jtS3Helper
jtLab Scratch 3 Helper app
- work on Electron
- run in task tray
- communicate with Scratch 3 through WebSocket

branches:
- Latest release and current development branch: `main`
- Current upstream version: 3.18.1 (2020/12/06)

# Build for Windows

The current build uses an existing Windows `scratch-desktop` production build
and does not rebuild or modify scratch-editor or scratch-desktop. Place `s3h`
and `scratch-desktop` as siblings on a Windows-accessible filesystem, with an
existing `scratch-desktop/dist/win-unpacked`. The jtBrickTiles `build dist`
command produces that Desktop output and assembles jtS3H as well.

In a Windows shell with Node.js and npm available, and WSL or Git Bash's
`bash` available in PATH, run the following in the `s3h` directory:

```sh
npm install --foreground-scripts
node node_modules/electron/install.js
bash scripts/install-external-apps.sh
npm run dist
```

The first command downloads and installs dependencies and changes `node_modules`
and possibly `package-lock.json`. Do not reuse Linux `node_modules` for Windows.
The second command downloads the Windows Electron executable if necessary;
jtBrickTiles's `start s3h` requires it even before the first Electron launch.
The third command prepares the external applications described below. The fourth
creates `jtS3H-win32-x64` containing jtS3H, its assets, the licenses of its
external applications, the micro:bit (UART) and micro:bit (GATT) programs with
their hex files and notices (`microbit/jtbricktiles-uart` and
`microbit/jtbricktiles-gatt`), and a copy of the existing Desktop build. It refuses to overwrite an existing output
directory, including one left by a failed build; inspect and remove or move it
yourself before retrying. It does not publish an installer.
The package uses electron-builder with ASAR disabled and may rebuild native
dependencies, changing `node_modules`.

`bash scripts/build.command --overwrite <desktop-output-directory>` explicitly selects
an existing unpacked Desktop and allows replacing the jtS3H output. jtBrickTiles
uses this form for `build s3h` and `build dist`; `npm run dist` without
arguments retains the no-overwrite behavior.
If the existing output is running, packaging stops without changing it; close
jtS3H and Scratch Desktop and try again.

## External applications

The Windows installer downloads WiFiManager from its latest GitHub release and
Gyan's latest FFmpeg essentials ZIP into `packages/`. It verifies the ZIPs'
published SHA-256 values. If the FFmpeg ZIP or its checksum cannot be downloaded
from gyan.dev, the installer downloads the essentials ZIP of the latest release
of Gyan's GitHub mirror (GyanD/codexffmpeg) and verifies the SHA-256 digest
published by GitHub instead. A checksum mismatch stops the installer without
trying the mirror. Licenses are retained, and executables are copied to
`asset/WiFiManager.exe` and `asset/ffplay.exe`.
Existing packages are reused without downloading or
updating; repair or remove an incomplete package before retrying. To update a
package, preserve any needed files, remove its directory, and rerun the
installer. Git must ignore `packages/` and the generated assets.

The installer needs Git, curl, jq, unzip, sha256sum, Windows PowerShell, and
WSL's `wslpath` or Git Bash's `cygpath`. On APT-based systems it attempts to
install missing jq, unzip, or coreutils using sudo; otherwise install missing
tools before running it. FFmpeg's archive and extracted files require
substantial disk space. The build checks that package executables and assets
match. The output keeps the executables only in `resources/app/asset`, and their
licenses and documents in `packages`.
Before sharing the output, see [License](#license).

The packaging regression test uses Windows PowerShell from WSL:

```sh
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -v
```

The JavaScript regression tests (`tests/test_*.js`) use Windows Node.js; the
WebSocket tests use loopback connections:

```sh
npm test
```

The micro:bit and Bluetooth host tests use fake noble, micro:bit and utility
process objects; they do not touch the Bluetooth adapter.

For a manual Mesh test, open `tests/jtMesh-host-test.sb3` on one PC and
`tests/jtMesh-peer-test.sb3` on another, each with its own running jtS3H. The
Mesh server relays a message only to the other clients and each jtS3H has one
Mesh connection, so one PC cannot test both sides. The green flag hosts Mesh,
or asks for the host's IP address and joins it. The space key changes the
project's variable and sends a broadcast; the other side shows the received
broadcast and the variable through the jtMesh sensor reporter. The `h` (host)
and `j` (peer) keys host or join again, and `s` stops hosting or leaves Mesh.
`python3 -I tests/make_mesh_sb3.py tests` regenerates both projects.

For a manual micro:bit test, open `tests/jtV2microbit-test.sb3` with jtS3H
running. The green flag asks for the micro:bit's five-letter name, connects,
and shows the bearing and the last response; the `countA` and `countB`
monitors count presses of buttons A and B, and the bearing monitor shows the
compass. The `k` key tells whether the compass is calibrated, `c` calibrates
it, `r` resets the counts and `d` disconnects. `python3 -I tests/make_microbit_sb3.py tests` regenerates it.

To check every block of micro:bit (GATT) on a micro:bit V2, program it with
[microbit/jtbricktiles-gatt-check](microbit/jtbricktiles-gatt-check/README.md), which starts all the
standard Bluetooth services and sends the micro:bit's own readings as events,
and open `tests/jtV2microbit-gatt-check.sb3`. The green flag asks for the name,
connects, and the `m` key starts reading the values into the monitors; the keys run the other blocks
(see the comment in the project), and the list `記録` shows the hats, the events,
the keys pressed and each new response in order. `python3 -I
tests/make_microbit_gatt_sb3.py tests` regenerates it.

To check every block of micro:bit (UART) on a micro:bit V1 or V2, program it with the shipped
[microbit/jtbricktiles-uart](microbit/jtbricktiles-uart/README.md) hex for its version and open
`tests/jtmicrobituart-check.sb3`. The green flag asks for the name and connects; the `m` key starts
reading the values and the `j` key reading the pins (P0 is the output, P1 and P2 are read). The other
keys run the other blocks (see the comment in the project), and the list `記録` shows the hats, the
keys pressed and each new response in order. On a V1, the values that only a V2 has stay empty and
their keys log the extension's answer that the block is for a V2. Turn off reading the pins before
trying the pin touches, since reading a pin switches it out of touch sensing.
`python3 -I tests/make_microbit_uart_sb3.py tests` regenerates it.

Only the PC that hosts Mesh listens for connections, on TCP port 42001. Allow
jtS3H in the Windows firewall on that PC, and also in the firewall of any
security software such as ESET: it may drop the connection silently, so that
joining times out (`ETIMEDOUT`) although ping and Remote Desktop work.

The repeater accepts WebSocket connections from the same PC only: it listens on
127.0.0.1 and rejects browsers whose page is neither Scratch Desktop nor an
editor opened from localhost. Open the development editor with a `localhost` or
`127.0.0.1` URL, not with the PC's LAN address.
It accepts text requests; binary WebSocket messages are logged and
ignored. Closing the repeater disconnects its existing WebSocket clients.
Requests and replies are associated with their originating WebSocket client.
Closing one helper connection does not stop another connected client's command
processing or close the device UDP sockets. Device sockets and the stream viewer
are closed when the last helper client disconnects; queued requests from closed
clients are discarded rather than executed after they leave.
A Tello command succeeds only if Tello replies `ok` (for a query such as
`battery?`, anything but an error). The reply to the client also has `replied`,
which is true whenever Tello replied, even with an error. Tello replies do not
name their command, and Tello can send more replies than expected (for example
`error` and then `ok` to `land` on the ground), so leftover replies are
discarded before each command, after an error, and on `reset`.
Tello also sends binary data at times, for example before the `ok` to `command`
just after the Wi-Fi connection. Data that is not text (not valid UTF-8, or with
control characters other than tabs and line breaks) is never taken as a reply;
the s3h console shows up to its first 32 bytes in hexadecimal.
Tello commands run one at a time and never wait for another one, so that Tello
does not move unexpectedly later: a command sent before the last one is finished
fails at once. The exceptions are `land`, which runs after the current command,
and a command sent during a query or a connection check, which are short. The
wait for a reply is 30 seconds for motions, 10 for settings, and 3 for queries;
clients must wait longer. Received Tello states, Mesh messages (sent on every
variable change) and `async` commands are handled immediately.
Tello replies `ok` to `land` before its propellers stop, so a `takeoff` sent
right after it can tip Tello over. Wait until they stop (for example, 5 seconds).
Tello seems to stop a single motion after about 10 to 12 seconds, replying
`error Not joystick` and landing (observed with `speed 10` and `forward 500`,
which moved only 1 to 2 m; the SDK guide does not explain this error). Keep each
motion shorter than about 10 seconds: for example, at speed 10 cm/s, move at
most 100 cm at a time. The default speed is 100 cm/s, the SDK maximum.
Tello EDU (SDK 2.0) and RoboMaster TT (SDK 3.0; it replies `30` to `sdk?`)
have commands that Tello (SDK 1.3) does not have: `stop`, `jump`, `mon`, `moff`,
`mdirection`, `ap`, `sdk?`, `sn?`, and `go` and `curve` with a mission pad ID.
Tello replies `unknown command` to them. After `command` succeeds, jtS3H asks
`sdk?`; if Tello replies `unknown command`, jtS3H refuses these commands
without sending them until the connection closes: they fail, and `replied` is
false. Before `command`, or if Tello did not reply, they are sent. The states
cannot tell: SDK 2.0 states lack the mission pad ID (`mid`) while the detection
is disabled, as SDK 1.3 states do. Tello EDU has not been tested, as none is
available; Tello and RoboMaster TT have been.
`stop` is sent at once like `emergency`. On RoboMaster TT it pauses the current
motion rather than cancelling it: the waiting command receives the `ok` to
`stop` and succeeds, and the drone then replies `forced stop`. It replies both
also when nothing moves, at times more than a second apart. `forced stop` is
never taken as a reply to another command, but a late `ok` can be, so wait a
few seconds after `stop` before the next command. A rotation sent after a
paused one continued toward the heading of the paused one: after `cw 360` was
paused, another `cw 360` stopped 360 degrees from where the first one started.
The `wifi` and `ap` blocks send a Wi-Fi password; jtS3H and the helper show it
as `***` in their logs, but the project file keeps it in the block as it is.
Do not share a project with a password in these blocks.
After Tello acknowledges `streamon`, the repeater starts `asset/ffplay.exe`.
Its output is streamed to the s3h console rather than accumulated in an
`exec` buffer; periodic player statistics are disabled. Repeated `streamon`
requests reuse the running viewer. A successful `streamoff` or repeater
shutdown stops that viewer (on Windows, only its owned process tree).
Missing executables and spawn errors fail the request; subsequent player
errors and nonzero exits are reported in the s3h console. A successful
`streamon` response is not a guarantee that video packets are being received.
The video uses the network: Tello sends it over UDP port 11111 to ffplay, and
jtS3H receives the replies and the state of Tello. If no video window opens
after `streamon`, allow `jtS3H.exe`, `resources\app\asset\ffplay.exe` (in the
package) and the Windows `svchost.exe` in the Windows firewall and in the
firewall of any security software on the PC. Security software has also been
seen to block `svchost.exe` on UDP port 11111.
ARP lookup uses the operating system's ARP cache to find a device IP by MAC
address. It does not depend on the localized entry type, and an absent cache
entry falls back to the configured target only when ping reports it alive.
Cached ARP entries also require a successful ping. After Wi-Fi association,
host confirmation is retried for up to 45 seconds; it stops if the SSID changes
or the interface disconnects. The jtTello Scratch extension allows 90 seconds
for its connection request, without extending other command deadlines.
The installed `arp` command must be available. Hardware validation of these
connection lifecycle changes is pending; other OSes have not been validated.
The `ping` module uses the system ping command; its raw output may be garbled
on Japanese Windows, so connection checks use the parsed `alive` value rather
than localized output text. On Windows, `alive` is true if a line has at least
three fields with `=` or `<`, such as `=32`, `<1ms` and `TTL=255`, which stay
ASCII in localized output; an unreachable message has none of them. The command
must be available.
On exit, jtS3H leaves the current Wi-Fi network only if it is the Tello network
that jtS3H itself connected to, and returns to the network used before it. The
Tello disconnect command returns to that network as well. Any other network is
left untouched.

Each connection attempt refreshes the Wi-Fi state and verifies the target host,
even when device sockets already exist. SSID changes or disconnection discard
the previous host, IP, UDP sockets, received status, and stream viewer. The
`isAlive` request also checks host reachability rather than cached Wi-Fi state
alone. It pings up to three times and only reports the result; it never closes
the connection, which could lose control of a flying Tello. jtS3H leaves the
Tello network when Tello has not replied to a ping for 15 seconds, after which a
flying Tello lands by itself without commands. A failed Wi-Fi state query counts
as a disconnection only if it fails three times in a row.

The network to return to is decided at each connection request: the one
in use then, or none if Wi-Fi is not connected. A request made while still on the
Tello network, such as a retry, keeps the previous decision. A failed connection
also returns to that network. Windows may still rejoin a saved network by itself;
turn off its "Connect automatically" to stay off it.

The first connection after jtS3H starts, and one to a different Tello, scans for
the network. Connecting again to the same Tello skips the scan, which takes
seconds, and scans only if it fails.

Limitations of the Wi-Fi operations: only a PC with a single Wi-Fi adapter has
been validated; `netsh` is run without naming an interface, and the behavior
with more than one adapter is not known. Recent Windows versions let `netsh`
and WiFiManager read Wi-Fi information only if location access is allowed in
the Windows privacy settings; keep it allowed. The behavior when it is denied
has not been validated (the Wi-Fi state probably cannot be read, and connections
fail). On a PC without a usable Wi-Fi adapter, a Tello connection request fails
with `Wi-Fi is not available:` and the reason, and exiting changes nothing; if
the adapter works but finds no network, it fails with `no Wi-Fi network found`.
The first case has been checked on a PC without a Wi-Fi adapter (stopping jtS3H
with Ctrl+C, not a normal exit); only simulated tests cover the second case.

On Windows, DNS deregistration of the previous network can delay Tello IPv4
readiness. Windows tries to update and remove this PC's DNS records on the DNS
servers of the previous network, and gives this PC an address on the Tello
network only after those tries end. A try ends at once if there is no route to
the server, but waits for a timeout of about 12 seconds if the request goes out
and is never answered. After an iPhone hotspot, the tries to its DNS servers
(an IPv4 address and an IPv6 link-local address) usually timed out, and Tello
answered 26 to 40 seconds after the connection, with or without a wired LAN;
a few connections answered in 9 to 12 seconds, for reasons not known. From a
campus Wi-Fi network, the tries usually failed at once, though a single timeout
(about 15 seconds) was also seen. The System event log shows them as DNS
Client events 8015 and 8033 (timeouts) or 8020 and 8038.
While waiting, jtS3H logs `jtWiFi:host check` lines with the IPv4 addresses of
this PC, the ARP entry and the ping result, when one of them changes and every
5 seconds: the address of the previous network may stay on the Wi-Fi adapter,
or an automatic private address (169.254.x.x) may appear, until an address on
the Tello network appears at the end of the wait. `WiFi left the network` is
logged when the Wi-Fi adapter leaves a network, including the previous network
when Tello is connected. In local comparison tests, disabling "Register this
connection's addresses in DNS" in the Wi-Fi adapter's IPv4 advanced DNS settings
eliminated the observed deregistration timeouts. This is an adapter-wide setting and may
affect name-based access to this PC, especially on managed networks. Change it
manually only if appropriate for the environment; jtS3H does not toggle it.

Run `jtS3H-win32-x64\jtS3H.exe` to launch Scratch and jtS3H. The package uses
the default Electron executable icon. Legacy dependencies have known security
vulnerabilities; the build is not yet validated for a safe public release.

### micro:bit over Bluetooth LE

`@abandonware/noble` is installed as an alias of `@stoprocent/noble` and uses
the Windows WinRT Bluetooth stack (`NOBLE_BINDINGS=win`); no driver change is
needed. noble is loaded only in a separate Electron utility process
(`src/ble/jtDevBLE.js`), started on the first micro:bit request by
`src/ble/jtDevBLEHost.js`. If noble crashes (for example, an access
violation when a link drops during a GATT subscription), only that process
ends: pending micro:bit requests fail, a disconnect is reported, and the host
process is restarted after a delay. Tello, Mesh and the WebSocket server keep
running. The host connects to one micro:bit at a time, waits for the whole
service discovery and subscribes to the characteristics whose notifications
are used (`buttonAState`, `buttonBState`, `magnetometerCalibration`,
`microbitEvent` and `uartTx`, when present) before reporting success, so that no subscription is in flight when a
later write stalls the device. The magnetometer data and bearing, notified
every 20 ms by default (about 100 notifications a second together), are not
subscribed; read them instead. `microbitEvent` notifies only the events that a
client asks for by writing `clientRequirements`. On a micro:bit with the UART
service, `microbitEvent` is left unsubscribed: the jtBrickTiles micro:bit (UART)
program does not use it, and subscribing to it makes a micro:bit V1 run out of
memory (error 020) on its first UART command.

Connecting right after a disconnect (the Scratch connect block disconnects
first) sometimes failed with `micro:bit disconnected.` during setup, about 1 in
10 times with a micro:bit V2, presumably while Windows was still closing the
previous link. When the micro:bit drops the link during setup, the host tries
once more within the same connection timeout.

When a link is lost, noble cleans up in a thread of its own and cancels the
operation in flight (`status: 3`) before it reports the disconnect. A disconnect
request in between made two threads clean up the same data and ended the host
process with an access violation, so after a failed read, write or subscription
the host waits for that report, up to 3 seconds, before it calls noble again.

If Bluetooth is off, `scan` and `connect` fail after about 5 seconds with the
adapter state (for example `poweredOff`). Turning Bluetooth off while connected
reports a disconnect at once. After Bluetooth is turned off and on again, noble
could no longer finish connecting and kept holding the micro:bit, which then
stopped advertising until jtS3H was restarted; so the host process now ends when
an adapter that has been on is turned off, and a fresh one is started about a
second later. Turn Bluetooth on again and connect; jtS3H need not be restarted.
noble also misses an adapter that is added or enabled later, so without an
adapter (`unsupported`) each failed `scan` or `connect` starts a fresh host
process, and the next one finds the adapter.

Requests use target `microbit` and are not queued behind Tello commands.
GATT values are relayed as hex strings and decoded by the client:

| Command | Reply message |
|---|---|
| `scan [seconds]` | JSON array of advertised `BBC micro:bit [...]` names |
| `connect <advertisement name>` | JSON `{name, subscribed}` |
| `disconnect` | `disconnected` or `not connected` |
| `status` | JSON `{connected, name, host}` |
| `read <characteristic>` | value as hex |
| `write <characteristic> <hex>` | `OK` (write with response) |
| `notified <characteristic>` | latest notification of a subscribed characteristic as hex, or empty before the first one; for `microbitEvent`, every event (4 bytes each) queued since the last request, up to the latest 64, which are then cleared |
| `forget <characteristic>` | `OK`; clears the cached notification so that a repeated value can be detected |

Characteristic names follow `GATT_PROFILE` in `src/ble/jtDevMicrobit.js`
(for example `buttonAState`, `magnetometerBearing`, `ledText`). The micro:bit
is disconnected when the last helper client disconnects.

Program the micro:bit with MakeCode Bluetooth services and set the project to
**No Pairing Required**; no Windows pairing is needed. Nearby people can then
connect to it as well. A micro:bit V1 runs out of memory (error `020`) with
three Bluetooth services; enable only the services in use. An uncalibrated
compass returns bearing `0` (V2) or an empty value (V1). Writing `1` to
`magnetometerCalibration` starts calibration on a V2, but hangs a V1; calibrate
a V1 on the device before connecting (for example with `input.calibrateCompass()`
on button A). A V1 calibrating while connected also hung, and then for a while
failed to start after a reset until it was reflashed.

`magnetometerData` holds the three axes in nT as signed 16-bit numbers, so an
axis beyond about ±32.8 µT wraps around and arrives with a wrong sign and size.
The Earth's field (about 50 µT) is enough for that in some orientations, and a
nearby magnet more so, and the value does not tell whether it wrapped. The
magnetic force block of **micro:bit (GATT)** is therefore only a rough guide;
use **micro:bit (UART)** to measure it, whose program converts the force to µT
on the micro:bit. The bearing is computed on the micro:bit and is not affected.
Calibration is stored on the device and survives resets and power cycles. A
micro:bit V2 keeps it when reflashed; a V1 lost it once and kept it another
time, so check it after reflashing a V1. A USB cable plugged into the micro:bit
shifts the bearing noticeably.

The Scratch extension **micro:bit (GATT)** works with the user's own MakeCode
program and uses only the Bluetooth services that the program starts. Start the
services for the blocks in use (MakeCode Bluetooth blocks), or start from
[microbit/jtbricktiles-gatt](microbit/jtbricktiles-gatt/README.md):
`jtbricktiles-gatt-v2.hex` starts them all on a V2, and `jtbricktiles-gatt-v1.hex`
starts the LED and button services on a V1, which runs out of memory with three
or more services. Both are built with the latest MakeCode; see
THIRD_PARTY_NOTICES.md there for the software in them.

| Blocks | MakeCode Bluetooth service |
|---|---|
| Text, number, icon, arrow, LED, plot, bar graph, scroll interval | `bluetooth.startLEDService()` |
| Buttons | `bluetooth.startButtonService()` |
| Gestures, acceleration, rotation | `bluetooth.startAccelerometerService()` |
| Bearing, magnetic force, compass calibration | `bluetooth.startMagnetometerService()` |
| Temperature | `bluetooth.startTemperatureService()` |
| Pins (digital, analog, servo) | `bluetooth.startIOPinService()` |
| Events to and from the MakeCode program | none (always available) |

Gestures are computed by the extension from the accelerometer data with the
thresholds of the micro:bit runtime. The 3g, 6g and 8g gestures, light level,
sound level, logo touch, music, LED brightness and radio have no standard
Bluetooth service and are not offered. Analog pin values are 8-bit over
Bluetooth and are scaled to 0-1023. The pin blocks offer the edge pins that the
LED matrix and the buttons do not use (P0, P1, P2, P8, P12-P16). Events use
`control.raiseEvent(id, value)` and `control.onEvent(id, 0, handler)` on the
micro:bit; the extension asks for the events of its event hats.

The Scratch extension **micro:bit (UART)** needs the jtBrickTiles micro:bit (UART)
program on the micro:bit instead of the user's own program; see
[microbit/jtbricktiles-uart](microbit/jtbricktiles-uart/README.md) for its hex files
(`jtbricktiles-uart-v2.hex` for a V2, built with MakeCode v7, and
`jtbricktiles-uart-v1.hex` for a V1, built with MakeCode v4; see
THIRD_PARTY_NOTICES.md there for the software in them), for rebuilding them and
for the protocol. It offers the MakeCode functions that the standard
services lack (light level, sound level and logo on a V2, music and sound
expressions, LED brightness, the 3g/6g/8g gestures, pin pulls and touches) and
answers a block when the micro:bit has finished it. jtS3H numbers each command,
writes it to `uartRx` in 20-byte pieces one line after another, and matches the
reply on `uartTx` by its number. A line may be up to 61 bytes with its number and
newline; the program stops taking commands until it is reset when it receives a
longer one, so jtS3H refuses to send it:

| Command | Reply message |
|---|---|
| `uart <command>` | the program's reply; an error if it starts with `?` |
| `uartread <command>` | the same, not logged (for repeated sensor reads) |
| `uartevents` | JSON array of the program's events (`b A`, `g shake`, ...) since the last request, up to the latest 64 |

A reply is awaited for up to 180 seconds, long enough for a scrolled text, a
melody or the compass calibration.

A micro:bit V2 sometimes stops sending over UART for good while the link stays
up, and starts again on a disconnect. With the values read all the time, this
happened every minute or so, also with the micro:bit left still, on two V2s and on
battery or USB power, while the micro:bit (GATT) extension ran without a break at
the same place. Use micro:bit (GATT) for a V2 over Bluetooth for now.

When a `uartread` has waited 10 seconds and nothing came from the micro:bit
meanwhile, jtS3H sends `hi`, which the program answers at once. Without an answer
within 5 seconds, jtS3H reconnects the micro:bit (it shows ✖ and then ✓), and the
commands that were waiting fail. While it reconnects, `status` still answers
connected and new commands wait for the reconnection, so that the extension does
not see a disconnect. The program does not answer `hi` during the compass
calibration either, so the micro:bit is reconnected during the calibration too, and
it may need a reset afterwards.

A micro:bit V1 has too little memory left with Bluetooth for the events, so it
runs `main-v1.ts`, which has no events, no music and no V2 functions. The
extension then polls the state of the buttons and the gesture (`st`)
every frame while the project has the hats for them, and starts the hats on its
changes. It also cuts a text to 20 characters on a V1 (50 on a V2): with the state
polled, a V1 stopped with error 020 on a text of 39 characters. The light sensor
(together with other commands) and the end of the compass calibration also stop
a V1 with error 020, and a V1 hangs after some hundred commands when the pin touches
are polled, so the extension refuses the light sensor, the compass and the pin
touches on a V1. A V1 can also hang when a command arrives right after a reply,
so the extension sends it one command at a time, 30 ms after the last reply.
`main-v1.ts`
sends a reply in pieces of 20 bytes, because a V1 drops the rest of a longer
Bluetooth write.

With **No Pairing Required**, anyone nearby with a Bluetooth LE app can connect
to a micro:bit, read its buttons and write to its LEDs. Only sensor values and
display data are exchanged, so the risk is mischief or a mix-up rather than a
data leak. A micro:bit accepts one connection at a time: while another PC is
connected, it does not appear in a scan and cannot be connected. For a class:

- Label each micro:bit with its five-letter name (shown, for example, by a
  MakeCode program that displays `control.deviceName()`) and connect to the
  micro:bit with that name; a scan also lists the micro:bits of other groups.
  Numbered labels can be used to assign a micro:bit to each PC or group.
- If your micro:bit is missing from a scan, another PC may be connected to it:
  disconnect there, or press the micro:bit's reset button.
- Turn off micro:bits that are not in use; closing Scratch disconnects the
  micro:bit (jtS3H disconnects when its last client leaves).
- Pairing modes such as MakeCode's JustWorks pairing need Windows pairing on
  each PC and have not been tested with jtS3H; use No Pairing Required.

## License

jtS3H is licensed under the MIT License; see [LICENSE](LICENSE).

The `jtS3H-win32-x64` directory is meant for use on the computer of the person
who built it. It also contains software under other licenses, including Scratch
Desktop (AGPL-3.0) and ffplay (GPL v3). Before giving it to others, you must
meet those licenses' requirements, such as providing the corresponding source
code, and follow the Scratch trademark policy; the build does not prepare what
is needed for that. Instead, we recommend that each person builds their own
copy with [jtBrickTiles](https://github.com/jtLabHIU/jtBrickTiles).

## How to run
- `git clone https://github.com/jtLabHIU/s3h.git`
- `cd s3h`
- `npm install --foreground-scripts` using Windows npm
- `node node_modules/electron/install.js` using Windows Node.js
- modify `/node_modules/wifi-control/lib/win32.js` (see below)
- `npm start`(invoke Scratch that compiled static) or `npm run devserv`(use Scratch that running on webpack-dev-server)

## modify wifi-control module
- add `chcp 437 & ` into before `netsh` of line 69 & 163

## further information
- [wifi-control](https://www.npmjs.com/package/wifi-control)
- [Tello SDK 2.0](https://dl-cdn.ryzerobotics.com/downloads/Tello/Tello%20SDK%202.0%20User%20Guide.pdf)
- [Tello binary command(Japanese)](https://qiita.com/mozzio369/items/a942a212c6b5d3fdeb48)
- [ Scratch 3.0 Extension specification](https://github.com/LLK/scratch-vm/blob/develop/docs/extensions.md)

## my Memo
- Tello vs Tello Edu
    - sdk?
        - unknown command: sdk? / 20

- chcp
    - 932 - Japanese Shift-JIS
    - 437 - English
    - 65001 - UTF-8
- arp -a
```
Interface: 192.168.10.2 --- 0x6
  Internet Address      Physical Address      Type
  192.168.10.1          60-60-1f-d2-d5-55     dynamic
  192.168.10.255        ff-ff-ff-ff-ff-ff     static

インターフェイス: 10.70.78.153 --- 0x5
  インターネット アドレス 物理アドレス           種類
  10.70.78.254          50-3d-e5-a0-0d-ff     動的
  10.70.78.255          ff-ff-ff-ff-ff-ff     静的
```

- ping -n 1 -w 4 192.168.10.1~254
```
Pinging 192.168.10.1 with 32 bytes of data:
Request timed out.

Ping statistics for 192.168.10.1:
    Packets: Sent = 1, Received = 0, Lost = 1 (100% loss),

Pinging 192.168.10.1 with 32 bytes of data:
Reply from 192.168.10.1: bytes=32 time=1ms TTL=255

Ping statistics for 192.168.10.1:
    Packets: Sent = 1, Received = 1, Lost = 0 (0% loss),
Approximate round trip times in milli-seconds:
    Minimum = 1ms, Maximum = 1ms, Average = 1ms


192.168.10.1 に ping を送信しています 32 バイトのデータ:
192.168.10.1 からの応答: バイト数 =32 時間 =1ms TTL=255

192.168.10.1 の ping 統計:
    パケット数: 送信 = 1、受信 = 1、損失 = 0 (0% の損失)、
ラウンド トリップの概算時間 (ミリ秒):
    最小 = 1ms、最大 = 1ms、平均 = 1ms

192.168.10.1 に ping を送信しています 32 バイトのデータ:
要求がタイムアウトしました。

192.168.10.1 の ping 統計:
    パケット数: 送信 = 1、受信 = 0、損失 = 1 (100% の損失)、
```

- ap command
send: ap ETROBO etrobocon_hkd
Response: OK,drone will reboot in 3s
Received 26 bytes from 192.168.10.1:8889

- multi tello
    - connect WiFi direct with the target Tello
    - send `ap SSID PASSWORD` command to tello
        - restart automatically as STA mode
    - ping to tello and mome IP and MAC pair
        - we can connect automatically that lookup with ARP command
    - sockCommand must listening different UDP port
    - all tello response to localhost:8889UDP only
        - these can recognize by IP address that tellos send

- todo 
limit 1 hop
scratch 1/2 helper compatible

- devSock
    - Tello can't reconnect to another UDP port, such make it by 0

- AP list auto-update on Windows
    - WiFiManager.exe requests a scan and returns SSID/BSSID information.

- jtMesh
    - Mesh is based upon remote sensor connections through port 42001
    - `scratch-vm/src/engine/variables.js`
    - packet: <size: 4 bytes><msg: size bytes>
    - Most message types contain human-readable strings made up of the following elements:
        - Unquoted single-word strings (cat, mouse-x)
        - Quoted strings ("a four word string", "embedded ""quotation marks"" are doubled")
        - Numbers (1, -1, 3.14, -1.2, .1, -.2)
        - Booleans (true or false)
        - Words and strings are encoded in UTF-8.
    - `sensor-update "note" 60 "seconds" 0.1`
    - `broadcast "play note"`
    - Scratch sends variable changes and broadcasts to jtS3H only while it hosts or has joined Mesh
      (until the helper connection is lost), and jtS3H does not log them: a project may change
      variables every frame.
    - [Scratch 2.0 Extension Protcol](https://en.scratch-wiki.info/w/images/ExtensionsDoc.HTTP-9-11.pdf)

- Scratch3 /broadcast
    - broadcast(args, util) and broadcastAndWait(args, util) are defined in `scratch-vm/src/blocks/scratch3_event.js`
        - `args`:object
            - BROADCAST_OPTION
                - id: uid
                - name: message
        - `util`:BlockUtility   (engine/block-utility.js)
            - sequencer:Sequencer
            - thread:Thread
            - __proto__
                - target: this.thread.target: Target (engine/target.js)
                - startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: broadcastOption});
                    - calls sequencer.runtime.startHats (engine/runtime.js)
- Scratch3 /sensorupdate
    - variable blocks are defined in `scratch-vm/src/blocks/scratch3_data.js`


## road to opencv

### for windows:

- download [cmake-3.16.0-rc4-win64-x64.zip](https://github.com/Kitware/CMake/releases/download/v3.16.0-rc2/cmake-3.16.0-rc2-win64-x64.zip) or latest one from [CMake website](https://cmake.org/download/)
- deflate into `$Pzenbu\cmake`
- open an **administrative Powershell** when you want to use `node-gyp` on Windows
- `Set-Item Env:Pzenbu "path\to\$Pzenbu"`
- `Set-Item Env:PATH "$Env:Pzenbu\node.js;$Env:Pzenbu\cmake\bin;$Env:PATH"`
- `cd path\to\your\workspace`
- `npm install -g windows-build-tools`
    - try `npm config get python` to check

### for mac

- download [cmake-3.16.0-rc4-Darwin-x86_64.dmg](https://github.com/Kitware/CMake/releases/download/v3.16.0-rc4/cmake-3.16.0-rc4-Darwin-x86_64.dmg) or latest one from [CMake website](https://cmake.org/download/)
- execute this file to mount as installer
- select `agree` button
- drag-and-drop `CMake` icon into `$Pzenbu`
- open the `Terminal`
- `Pzenbu="path/to/$Pzenbu"`
- `PATH="$Pzenbu/CMake.app/Contents/bin:$PATH"`

### for common

- `npm install -g node-gyp`
- add entry into `package.json`
```
  ,
  "opencv4nodejs": {
    "autoBuildOpencvVersion": "4.1.1"
  }
```
- `npm install --save opencv4nodejs`
- `git clone https://github.com/justadudewhohacks/opencv4nodejs.git`


- ToDo: electorn-rebuild
    - `cd ..`
    - `git clone https://github.com/justadudewhohacks/opencv-electron.git`
    - `cd opencv-electron/plain-js`
    - `npm install`

`.\ffmpeg -i udp://0.0.0.0:11111 -f sdl "tello"`
