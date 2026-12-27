/**
 * jtBrickTiles micro:bit (UART) program
 *
 * Runs the commands that the Scratch extension "micro:bit (UART)" sends through jtS3H
 * over the Bluetooth UART service, one line each: "<ID> <command> [arguments...]".
 * Each command runs in its own fiber and is answered with "<ID> <value>" when it
 * finishes ("<ID> ?<reason>" on an error). Lines starting with "!" are events:
 *   !b A | !b B | !b AB      button pressed
 *   !g <gesture>             gesture (shake, logoUp, ..., freeFall; 3g, 6g, 8g after "gw <name>")
 *   !t <pin>                 pin P0-P2 touched (after "tw <pin>")
 *   !l                       logo touched (V2, after "lw")
 *
 * The micro:bit V1 has too little memory left with Bluetooth for events, fibers per
 * command and the music, so main-v1.ts (made by make_v1.py) runs the commands one by
 * one, sends no events and answers "?V2 only" to the music, "gw", "tw" and the V2
 * commands; the extension polls "st" for the buttons, gestures and touches instead.
 *
 * Copyright (C) 2026 jtLab, Hokkaido Information University
 * MIT License (see LICENSE of jtS3H)
 */

const PROGRAM_VERSION = "jtScratch-uart 1"

let scrollInterval = 150
let sending = false
let touchWatched: number[] = []
let logoWatched = false
let gesturesWatched: string[] = []

// Send one whole line; fibers wait so that two lines never mix.
// The V1 sends up to 20 bytes at a time over Bluetooth and drops the rest of a longer write,
// so it sends a line in pieces of 20 bytes; each write waits until the piece is received.
function send(line: string) {
    while (sending) basic.pause(1)
    sending = true
    // V2 BEGIN
    bluetooth.uartWriteLine(line)
    // V2 END
//V1     const text = line + serial.NEW_LINE
//V1     for (let k = 0; k < text.length; k += 20) bluetooth.uartWriteString(text.substr(k, 20))
    sending = false
}

function notify(event: string) {
    send("!" + event)
}

function digitalPin(n: number): DigitalPin {
    switch (n) {
        case 0: return DigitalPin.P0
        case 1: return DigitalPin.P1
        case 2: return DigitalPin.P2
        case 3: return DigitalPin.P3
        case 4: return DigitalPin.P4
        case 5: return DigitalPin.P5
        case 6: return DigitalPin.P6
        case 7: return DigitalPin.P7
        case 8: return DigitalPin.P8
        case 9: return DigitalPin.P9
        case 10: return DigitalPin.P10
        case 11: return DigitalPin.P11
        case 12: return DigitalPin.P12
        case 13: return DigitalPin.P13
        case 14: return DigitalPin.P14
        case 15: return DigitalPin.P15
        case 16: return DigitalPin.P16
        case 19: return DigitalPin.P19
        default: return DigitalPin.P20
    }
}

function isDigitalPin(n: number): boolean {
    return (n >= 0 && n <= 16) || n == 19 || n == 20
}

function analogPin(n: number): AnalogPin {
    switch (n) {
        case 0: return AnalogPin.P0
        case 1: return AnalogPin.P1
        case 2: return AnalogPin.P2
        case 3: return AnalogPin.P3
        case 4: return AnalogPin.P4
        default: return AnalogPin.P10
    }
}

function isAnalogPin(n: number): boolean {
    return (n >= 0 && n <= 4) || n == 10
}

function touchPin(n: number): TouchPin {
    if (n == 1) return TouchPin.P1
    if (n == 2) return TouchPin.P2
    return TouchPin.P0
}

function dimension(name: string): Dimension {
    if (name == "y") return Dimension.Y
    if (name == "z") return Dimension.Z
    if (name == "s") return Dimension.Strength
    return Dimension.X
}

const GESTURE_NAMES = ["shake", "logoUp", "logoDown", "screenUp", "screenDown", "tiltLeft", "tiltRight",
    "freeFall", "3g", "6g", "8g"]

function gesture(name: string): Gesture {
    switch (GESTURE_NAMES.indexOf(name)) {
        case 1: return Gesture.LogoUp
        case 2: return Gesture.LogoDown
        case 3: return Gesture.ScreenUp
        case 4: return Gesture.ScreenDown
        case 5: return Gesture.TiltLeft
        case 6: return Gesture.TiltRight
        case 7: return Gesture.FreeFall
        case 8: return Gesture.ThreeG
        case 9: return Gesture.SixG
        case 10: return Gesture.EightG
        default: return Gesture.Shake
    }
}

// Send "!g <name>" when the gesture happens; each gesture is listened to once.
function watchGesture(name: string) {
    if (gesturesWatched.indexOf(name) >= 0) return
    gesturesWatched.push(name)
    input.onGesture(gesture(name), function () { notify("g " + name) })
}

// V2 BEGIN
function melody(index: number): Melodies {
    switch (index) {
        case 1: return Melodies.Entertainer
        case 2: return Melodies.Prelude
        case 3: return Melodies.Ode
        case 4: return Melodies.Nyan
        case 5: return Melodies.Ringtone
        case 6: return Melodies.Funk
        case 7: return Melodies.Blues
        case 8: return Melodies.Birthday
        case 9: return Melodies.Wedding
        case 10: return Melodies.Funeral
        case 11: return Melodies.Punchline
        case 12: return Melodies.Baddy
        case 13: return Melodies.Chase
        case 14: return Melodies.BaDing
        case 15: return Melodies.Wawawawaa
        case 16: return Melodies.JumpUp
        case 17: return Melodies.JumpDown
        case 18: return Melodies.PowerUp
        case 19: return Melodies.PowerDown
        default: return Melodies.Dadadadum
    }
}
// V2 END

function flag(value: boolean): string {
    return value ? "1" : "0"
}

// Commands of the micro:bit V2 only; main-v1.ts also leaves out the music and the events.
// V2 BEGIN
const V2_COMMANDS = ["sl", "lg", "lw", "se", "sp"]
// V2 END
//V1 const V2_COMMANDS = ["sl", "lg", "lw", "se", "sp", "pt", "rt", "rs", "ms", "vo", "tp", "ml", "gw", "tw"]

// The state for polling: "<A><B> <index of the gesture in GESTURE_NAMES, or -1> <touch of each pin>",
// such as "10 3 01" for "st 0 2" while A is pressed, the screen is up and P2 is touched.
function pollState(args: string[]): string {
    let current = -1
    for (let k = 0; k < 8 && current < 0; k++) {
        if (input.isGesture(gesture(GESTURE_NAMES[k]))) current = k
    }
    let touches = ""
    for (let k = 0; k < args.length; k++) {
        const pin = parseFloat(args[k])
        if (pin < 0 || pin > 2) return "?bad pin"
        touches += flag(input.pinIsPressed(touchPin(pin)))
    }
    return flag(input.buttonIsPressed(Button.A)) + flag(input.buttonIsPressed(Button.B)) + " " + current + " " +
        touches
}

// V2 BEGIN
function playSound(index: number) {
    switch (index) {
        case 1: soundExpression.happy.playUntilDone(); break
        case 2: soundExpression.hello.playUntilDone(); break
        case 3: soundExpression.mysterious.playUntilDone(); break
        case 4: soundExpression.sad.playUntilDone(); break
        case 5: soundExpression.slide.playUntilDone(); break
        case 6: soundExpression.soaring.playUntilDone(); break
        case 7: soundExpression.spring.playUntilDone(); break
        case 8: soundExpression.twinkle.playUntilDone(); break
        case 9: soundExpression.yawn.playUntilDone(); break
        default: soundExpression.giggle.playUntilDone()
    }
}

function runV2(command: string, a: number): string {
    if (command == "sl") return "" + input.soundLevel()
    if (command == "lg") return flag(input.logoIsPressed())
    if (command == "lw") {
        if (!logoWatched) {
            logoWatched = true
            input.onLogoEvent(TouchButtonEvent.Pressed, function () { notify("l") })
        }
        return ""
    }
    if (command == "se") { playSound(a); return "" }
    music.setBuiltInSpeakerEnabled(a != 0)
    return ""
}
// V2 END
//V1 function runV2(command: string, a: number): string {
//V1     return "?V2 only"
//V1 }

// Run one command and return its value; a value starting with "?" is an error.
function run(command: string, args: string[], rest: string): string {
    const a = args.length > 0 ? parseFloat(args[0]) : 0
    const b = args.length > 1 ? parseFloat(args[1]) : 0
    if (V2_COMMANDS.indexOf(command) >= 0) return runV2(command, a)
    // display
    if (command == "hi") return PROGRAM_VERSION
    if (command == "t") { basic.showString(rest, scrollInterval); return "" }
    if (command == "n") { basic.showNumber(a, scrollInterval); return "" }
    if (command == "i") {
        for (let k = 0; k < 25; k++) {
            if (rest.charAt(k) == "1") led.plot(k % 5, Math.idiv(k, 5))
            else led.unplot(k % 5, Math.idiv(k, 5))
        }
        return ""
    }
    if (command == "c") { basic.clearScreen(); return "" }
    if (command == "si") { scrollInterval = Math.max(0, a); return "" }
    if (command == "p") { led.plot(a, b); return "" }
    if (command == "u") { led.unplot(a, b); return "" }
    if (command == "o") { led.toggle(a, b); return "" }
    if (command == "q") return flag(led.point(a, b))
    if (command == "bg") { led.plotBarGraph(a, b); return "" }
    if (command == "br") { led.setBrightness(a); return "" }
    if (command == "gb") return "" + led.brightness()
    // input
    if (command == "ba") {
        if (rest == "AB") return flag(input.buttonIsPressed(Button.AB))
        return flag(input.buttonIsPressed(rest == "B" ? Button.B : Button.A))
    }
    if (command == "ig") return flag(input.isGesture(gesture(rest)))
    if (command == "ac") return "" + input.acceleration(dimension(rest))
    if (command == "ro") return "" + input.rotation(rest == "r" ? Rotation.Roll : Rotation.Pitch)
    if (command == "ar") {
        if (a == 1) input.setAccelerometerRange(AcceleratorRange.OneG)
        else if (a == 4) input.setAccelerometerRange(AcceleratorRange.FourG)
        else if (a == 8) input.setAccelerometerRange(AcceleratorRange.EightG)
        else input.setAccelerometerRange(AcceleratorRange.TwoG)
        return ""
    }
    if (command == "ll") return "" + input.lightLevel()
    if (command == "tm") return "" + input.temperature()
    if (command == "st") return pollState(args)
    if (command == "gw") {
        if (GESTURE_NAMES.indexOf(rest) < 0) return "?bad gesture"
        watchGesture(rest)
        return ""
    }
    if (command == "tc") return flag(input.pinIsPressed(touchPin(a)))
    if (command == "tw") {
        if (a < 0 || a > 2) return "?bad pin"
        if (touchWatched.indexOf(a) < 0) {
            touchWatched.push(a)
            const pin = a
            input.onPinPressed(touchPin(pin), function () { notify("t " + pin) })
        }
        return ""
    }
    // compass
    if (command == "hd") return "" + input.compassHeading()
    if (command == "mf") return "" + input.magneticForce(dimension(rest))
    if (command == "cc") { input.calibrateCompass(); return "" }
    // music
    // V2 BEGIN
    if (command == "pt") { music.playTone(a, b); return "" }
    if (command == "rt") { music.ringTone(a); return "" }
    if (command == "rs") { music.rest(a); return "" }
    if (command == "ms") { music.stopAllSounds(); return "" }
    if (command == "vo") { music.setVolume(a); return "" }
    if (command == "tp") { music.setTempo(a); return "" }
    if (command == "ml") {
        music.startMelody(music.builtInMelody(melody(a)), MelodyOptions.Once)
        return ""
    }
    // V2 END
    // pins
    if (command == "dw" || command == "dr" || command == "pl") {
        if (!isDigitalPin(a)) return "?bad pin"
        const pin = digitalPin(a)
        if (command == "dw") { pins.digitalWritePin(pin, b ? 1 : 0); return "" }
        if (command == "dr") return "" + pins.digitalReadPin(pin)
        if (b == 1) pins.setPull(pin, PinPullMode.PullUp)
        else if (b == 2) pins.setPull(pin, PinPullMode.PullDown)
        else pins.setPull(pin, PinPullMode.PullNone)
        return ""
    }
    if (command == "aw" || command == "ad" || command == "ap" || command == "sv" || command == "sw") {
        if (!isAnalogPin(a)) return "?bad pin"
        const pin = analogPin(a)
        if (command == "aw") { pins.analogWritePin(pin, b); return "" }
        if (command == "ad") return "" + pins.analogReadPin(pin)
        if (command == "ap") { pins.analogSetPeriod(pin, b); return "" }
        if (command == "sw") { pins.servoSetPulse(pin, b); return "" }
        pins.servoWritePin(pin, b)
        return ""
    }
    if (command == "dn") return control.deviceName()
    return "?unknown command"
}

// One received line: "<ID> <command> [arguments...]"
function handle(line: string) {
    const parts = line.split(" ")
    if (parts.length < 2) return
    const id = parts[0]
    const command = parts[1]
    const args = parts.slice(2)
    const rest = args.join(" ")
    send(id + " " + run(command, args, rest))
}

bluetooth.startUartService()
bluetooth.onUartDataReceived(serial.delimiters(Delimiters.NewLine), function () {
    const line = bluetooth.uartReadUntil(serial.delimiters(Delimiters.NewLine))
    // The V1 has too little memory for a fiber per command, so it runs them one by one.
    // V2 BEGIN
    if (line.length > 0) control.inBackground(function () { handle(line) })
    // V2 END
//V1     if (line.length > 0) handle(line)
})
// The V1 shows no icons on connecting and listens to no events, for its little memory.
// V2 BEGIN
bluetooth.onBluetoothConnected(function () {
    basic.showIcon(IconNames.Yes)
    basic.pause(300)
    basic.clearScreen()
})
bluetooth.onBluetoothDisconnected(function () {
    basic.showIcon(IconNames.No)
    basic.pause(300)
    basic.clearScreen()
})
input.onButtonPressed(Button.A, function () { notify("b A") })
input.onButtonPressed(Button.B, function () { notify("b B") })
input.onButtonPressed(Button.AB, function () { notify("b AB") })
// Listening for 3g, 6g or 8g widens the accelerometer range, so they wait for "gw".
for (let k = 0; k < 8; k++) watchGesture(GESTURE_NAMES[k])
// V2 END
basic.showIcon(IconNames.Diamond)
basic.pause(500)
basic.clearScreen()
