// jtBrickTiles micro:bit (GATT) program for a micro:bit V2.
// Starts every standard Bluetooth service that the Scratch extension
// micro:bit (GATT) uses, so that all its blocks work without other code.
// Add your own code below; the event blocks work with
// control.raiseEvent(id, value) and control.onEvent(id, 0, handler).

bluetooth.startLEDService()
bluetooth.startButtonService()
bluetooth.startAccelerometerService()
bluetooth.startMagnetometerService()
bluetooth.startTemperatureService()
bluetooth.startIOPinService()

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
