/**
 * jtScratch micro:bit (UART) program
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
 * Copyright (C) 2026 jtLab, Hokkaido Information University
 * MIT License (see LICENSE of jtS3H)
 */

const PROGRAM_VERSION = "jtScratch-uart 1"

let scrollInterval = 150
let sending = false
let touchWatched: number[] = []
let logoWatched = false
let highGWatched: string[] = []

// Send one whole line; fibers wait so that two lines never mix.
function send(line: string) {
    while (sending) basic.pause(1)
    sending = true
    bluetooth.uartWriteLine(line)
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

function flag(value: boolean): string {
    return value ? "1" : "0"
}

// Run one command and return its value; a value starting with "?" is an error.
function run(command: string, args: string[], rest: string): string {
    const a = args.length > 0 ? parseFloat(args[0]) : 0
    const b = args.length > 1 ? parseFloat(args[1]) : 0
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
    if (command == "sl") return "" + input.soundLevel()
    if (command == "tm") return "" + input.temperature()
    if (command == "lg") return flag(input.logoIsPressed())
    if (command == "lw") {
        if (!logoWatched) {
            logoWatched = true
            input.onLogoEvent(TouchButtonEvent.Pressed, function () { notify("l") })
        }
        return ""
    }
    if (command == "gw") {
        // Listening for 3g, 6g or 8g widens the accelerometer range, so only when asked.
        if (rest != "3g" && rest != "6g" && rest != "8g") return "?bad gesture"
        if (highGWatched.indexOf(rest) < 0) {
            highGWatched.push(rest)
            const name = rest
            input.onGesture(gesture(name), function () { notify("g " + name) })
        }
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
    if (command == "se") { playSound(a); return "" }
    if (command == "sp") { music.setBuiltInSpeakerEnabled(a != 0); return "" }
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
    if (line.length > 0) control.inBackground(function () { handle(line) })
})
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
input.onGesture(Gesture.Shake, function () { notify("g shake") })
input.onGesture(Gesture.LogoUp, function () { notify("g logoUp") })
input.onGesture(Gesture.LogoDown, function () { notify("g logoDown") })
input.onGesture(Gesture.ScreenUp, function () { notify("g screenUp") })
input.onGesture(Gesture.ScreenDown, function () { notify("g screenDown") })
input.onGesture(Gesture.TiltLeft, function () { notify("g tiltLeft") })
input.onGesture(Gesture.TiltRight, function () { notify("g tiltRight") })
input.onGesture(Gesture.FreeFall, function () { notify("g freeFall") })
basic.showIcon(IconNames.Diamond)
basic.pause(500)
basic.clearScreen()
