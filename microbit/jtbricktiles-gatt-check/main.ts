// jtBrickTiles micro:bit (GATT) check program for a micro:bit V2.
// Starts every standard Bluetooth service that the micro:bit (GATT) blocks use,
// and sends the micro:bit's own readings to Scratch as events, so that they can
// be compared with the values that the extension computes.

bluetooth.startLEDService()
bluetooth.startButtonService()
bluetooth.startAccelerometerService()
bluetooth.startMagnetometerService()
bluetooth.startTemperatureService()
bluetooth.startIOPinService()

// Event IDs (Scratch hat "micro:bitからイベント [ID] を受け取ったとき")
const EVT_ECHO = 9000      // reply to 9001: the received value + 1
const EVT_FROM_SCRATCH = 9001
const EVT_LOGO = 9002      // logo touched: how many times
const EVT_GESTURE = 9003   // gesture detected by the micro:bit (codes below)
const EVT_PITCH = 9004     // pitch of input.rotation() + 1000, on a request
const EVT_ROLL = 9005      // roll of input.rotation() + 1000, on a request
const EVT_TEMP = 9006      // input.temperature() + 1000, on a request
const EVT_REQUEST = 9007   // from Scratch: send the readings above now
// Event values are 0-65535, so signed readings are sent with 1000 added.
const OFFSET = 1000

// Show that the program has started, and the link state.
basic.showIcon(IconNames.SmallDiamond)
basic.pause(500)
basic.clearScreen()
bluetooth.onBluetoothConnected(function () {
    basic.showIcon(IconNames.Yes)
})
bluetooth.onBluetoothDisconnected(function () {
    basic.showIcon(IconNames.No)
})

// Echo an event from Scratch back with its value + 1.
control.onEvent(EVT_FROM_SCRATCH, 0, function () {
    control.raiseEvent(EVT_ECHO, control.eventValue() + 1)
})

// Gestures in the order of the Scratch menu:
// 1 shake, 2 logo up, 3 logo down, 4 screen up, 5 screen down,
// 6 tilt left, 7 tilt right, 8 free fall
input.onGesture(Gesture.Shake, function () {
    control.raiseEvent(EVT_GESTURE, 1)
})
input.onGesture(Gesture.LogoUp, function () {
    control.raiseEvent(EVT_GESTURE, 2)
})
input.onGesture(Gesture.LogoDown, function () {
    control.raiseEvent(EVT_GESTURE, 3)
})
input.onGesture(Gesture.ScreenUp, function () {
    control.raiseEvent(EVT_GESTURE, 4)
})
input.onGesture(Gesture.ScreenDown, function () {
    control.raiseEvent(EVT_GESTURE, 5)
})
input.onGesture(Gesture.TiltLeft, function () {
    control.raiseEvent(EVT_GESTURE, 6)
})
input.onGesture(Gesture.TiltRight, function () {
    control.raiseEvent(EVT_GESTURE, 7)
})
input.onGesture(Gesture.FreeFall, function () {
    control.raiseEvent(EVT_GESTURE, 8)
})

// On a request from Scratch, send the micro:bit's own readings, so that the
// micro:bit can be held still at any angle while they are compared.
control.onEvent(EVT_REQUEST, 0, function () {
    control.raiseEvent(EVT_PITCH, input.rotation(Rotation.Pitch) + OFFSET)
    control.raiseEvent(EVT_ROLL, input.rotation(Rotation.Roll) + OFFSET)
    control.raiseEvent(EVT_TEMP, input.temperature() + OFFSET)
})

// On a logo touch, send the touch count.
let logoCount = 0
input.onLogoEvent(TouchButtonEvent.Pressed, function () {
    logoCount += 1
    control.raiseEvent(EVT_LOGO, logoCount)
})
