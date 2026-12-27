// jtBrickTiles micro:bit (GATT) program for a micro:bit V1.
// A V1 runs out of memory with three or more Bluetooth services, so this
// program starts only the LED and button services: the display and button
// blocks of the Scratch extension micro:bit (GATT) work. To use other blocks,
// replace them with at most two services in all (see README.md).
// The event blocks work without a service.

bluetooth.startLEDService()
bluetooth.startButtonService()

// Show that the program has started. The link state is not shown: with event hats in the
// project, showing an icon on a disconnection ran a V1 out of memory (020).
basic.showIcon(IconNames.SmallDiamond)
basic.pause(500)
basic.clearScreen()
