'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load() {
    let listens = 0;
    const logs = [];
    const noble = new EventEmitter();
    noble.state = 'poweredOn';
    const sleep = () => new Promise(() => {});
    sleep.waitPromise = async () => false;
    sleep.wait = async (_timeout, _interval, predicate) => predicate();
    const fakeRequire = name => {
        if (name === '@abandonware/noble') return noble;
        if (name === './jtSleep') return sleep;
        if (name === 'http') {
            return {createServer: () => ({listen() { listens++; }})};
        }
        return require(name);
    };
    const mod = {exports: {}};
    const filename = path.join(__dirname, '..', 'src', 'jtDevice', 'jtDevMicrobit.js');
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        module: mod,
        exports: mod.exports,
        require: fakeRequire,
        Buffer,
        setTimeout,
        clearTimeout,
        console: {log(...args) { logs.push(args.join(' ')); }, error() {}}
    }, {filename});
    return {Microbit: mod.exports, noble, logs, listens: () => listens};
}

function clientOf(Microbit) {
    const client = Object.create(Microbit.prototype);
    client._handlers = {};
    client._services = {};
    client._characteristics = {};
    client._data = {};
    client._pendingOperations = new Set();
    client._servicesDiscovered = false;
    client._discoveryPending = 0;
    return client;
}

test('importing the module does not run a test or open HTTP', () => {
    const fixture = load();
    assert.equal(fixture.listens(), 0);
});

test('service discovery follows the nested GATT profile and registers button A', () => {
    const {Microbit} = load();
    const client = clientOf(Microbit);
    const profile = Microbit.GATT_PROFILE.microbit.button;
    const characteristic = {uuid: profile.characteristics.buttonAState.uuid.toLowerCase()};
    const service = new EventEmitter();
    service.uuid = profile.uuid.toLowerCase();
    service.discoverCharacteristics = (...args) => {
        const callback = args.at(-1);
        if (typeof callback === 'function') callback(null, [characteristic]);
        else service.emit('characteristicsDiscover', [characteristic]);
    };
    client._onServicesDiscover([service]);
    assert.equal(client._services.button, service);
    assert.equal(client._characteristics.buttonAState, characteristic);
});

test('characteristic discovery uses each definition UUID', () => {
    const {Microbit} = load();
    const client = clientOf(Microbit);
    const profile = Microbit.GATT_PROFILE.microbit.button;
    const characteristic = {uuid: profile.characteristics.buttonAState.uuid.toLowerCase()};
    client._onCharacteristicsDiscover([characteristic], profile);
    assert.equal(client._characteristics.buttonAState, characteristic);
});

test('reading an undiscovered characteristic fails instead of returning a number', async () => {
    const {Microbit} = load();
    const client = clientOf(Microbit);
    await assert.rejects(client.read('buttonAState'), /not ready/);
});

test('waiting for readiness fails if button A was not discovered', async () => {
    const {Microbit} = load();
    const client = clientOf(Microbit);
    await assert.rejects(client.waitReady(), /Timed out waiting for buttonAState/);
});

test('waiting for readiness propagates connection failures', async () => {
    const {Microbit} = load();
    const client = clientOf(Microbit);
    client._error = new Error('Connection refused');
    await assert.rejects(client.waitReady(), /Connection refused/);
});

test('button A reads preserve released, pressed and long-press states', async () => {
    const {Microbit} = load();
    const client = clientOf(Microbit);
    for (const state of [0, 1, 2]) {
        client._characteristics.buttonAState = {
            read(callback) { callback(null, Buffer.from([state])); }
        };
        const data = await client.read('buttonAState');
        assert.equal(data.length, 1);
        assert.equal(data.readUInt8(0), state);
    }
});

test('button service is sufficient for readiness without the magnetometer', async () => {
    const {Microbit} = load();
    const client = clientOf(Microbit);
    client._characteristics.buttonAState = {};
    await client.waitReady();
});

test('notification reads ignore ordinary read responses', async () => {
    const {Microbit} = load();
    const client = clientOf(Microbit);
    const characteristic = new EventEmitter();
    characteristic.uuid = Microbit.GATT_PROFILE.microbit.button.characteristics.buttonAState.uuid.toLowerCase();
    characteristic.subscribe = callback => {
        characteristic.emit('data', Buffer.from([1]), false);
        callback(null);
    };
    client._onCharacteristicsDiscover([characteristic], Microbit.GATT_PROFILE.microbit.button);
    assert.equal(await client.getNotify('buttonAState'), -1);
});

test('notification subscription failures are rejected', async () => {
    const {Microbit} = load();
    const client = clientOf(Microbit);
    const characteristic = new EventEmitter();
    characteristic.uuid = Microbit.GATT_PROFILE.microbit.button.characteristics.buttonAState.uuid.toLowerCase();
    characteristic.subscribe = callback => callback(new Error('Subscription denied'));
    client._onCharacteristicsDiscover([characteristic], Microbit.GATT_PROFILE.microbit.button);
    await assert.rejects(client.getNotify('buttonAState'), /Subscription denied/);
});

test('notifications deliver button state and subscribe only once', async () => {
    const {Microbit} = load();
    const client = clientOf(Microbit);
    let subscriptions = 0;
    const characteristic = new EventEmitter();
    characteristic.uuid = Microbit.GATT_PROFILE.microbit.button.characteristics.buttonAState.uuid.toLowerCase();
    characteristic.subscribe = callback => {
        subscriptions++;
        callback(null);
        characteristic.emit('data', Buffer.from([1]), true);
    };
    client._onCharacteristicsDiscover([characteristic], Microbit.GATT_PROFILE.microbit.button);
    assert.equal((await client.getNotify('buttonAState'))[0], 1);
    characteristic.emit('data', Buffer.from([0]), true);
    assert.equal((await client.getNotify('buttonAState'))[0], 0);
    assert.equal(subscriptions, 1);
});

test('closing a session disconnects and removes listeners without stopping the adapter', async () => {
    const {Microbit, noble} = load();
    const client = clientOf(Microbit);
    let adapterStops = 0;
    let disconnects = 0;
    noble.stop = () => { adapterStops++; };
    const handler = () => {};
    noble.on('discover', handler);
    client._handlers = {discover: handler};
    client._target = {
        state: 'connected',
        async disconnectAsync() { disconnects++; }
    };
    const characteristic = new EventEmitter();
    const listener = () => {};
    characteristic.on('data', listener);
    client._characteristics.buttonAState = characteristic;
    client._data.buttonAState = {listener};
    await client.close(false);
    assert.equal(disconnects, 1);
    assert.equal(adapterStops, 0);
    assert.equal(noble.listenerCount('discover'), 0);
    assert.equal(characteristic.listenerCount('data'), 0);
    assert.equal(client._target, null);
    assert.equal(Object.keys(client._characteristics).length, 0);
    await assert.rejects(client.getNotify('buttonAState'), /closed/);
});

test('unexpected disconnect discards the device, services and cached notifications', () => {
    const {Microbit, noble} = load();
    const client = clientOf(Microbit);
    client._targetName = 'BBC micro:bit [test]';
    const peripheral = new EventEmitter();
    peripheral.advertisement = {localName: client._targetName};
    peripheral.connect = callback => callback(null);
    peripheral.discoverServices = (_uuids, callback) => callback(null, []);
    noble.stopScanning = callback => callback(null);
    client._onDiscover(peripheral);
    client._services.button = {};
    client._data.buttonAState = {ready: true, rawValue: Buffer.from([1])};
    peripheral.emit('disconnect');
    assert.equal(client._target, null);
    assert.equal(Object.keys(client._services).length, 0);
    assert.equal(Object.keys(client._characteristics).length, 0);
    assert.equal(Object.keys(client._data).length, 0);
    assert.match(client._error.message, /disconnected/);
    assert.equal(client._error.code, 'MICROBIT_DISCONNECTED');
});

test('disconnect rejects an in-flight read without waiting for the read timeout', async () => {
    const {Microbit} = load();
    const client = clientOf(Microbit);
    let callback;
    client._characteristics.buttonAState = {read: handler => { callback = handler; }};
    const pending = client.read('buttonAState');
    const error = new Error('micro:bit disconnected.');
    client._error = error;
    client._discardDevice(error);
    await assert.rejects(pending, /disconnected/);
    assert.equal(client._pendingOperations.size, 0);
    callback(null, Buffer.from([1]));
    await assert.rejects(client.read('buttonAState'), /disconnected/);
    await assert.rejects(client.getNotify('buttonAState'), /disconnected/);
});

test('writing an undiscovered characteristic fails instead of returning a number', async () => {
    const {Microbit} = load();
    const client = clientOf(Microbit);
    await assert.rejects(client.write('ledText', Buffer.from('HI')), /not ready/);
});

test('writes send the value with response and resolve on acknowledgement', async () => {
    const {Microbit} = load();
    const client = clientOf(Microbit);
    const written = [];
    client._characteristics.ledText = {
        write(data, withoutResponse, callback) {
            written.push({data, withoutResponse});
            callback(null);
        }
    };
    assert.equal(await client.write('ledText', Buffer.from('HI')), 0);
    assert.equal(written.length, 1);
    assert.equal(written[0].data.toString(), 'HI');
    assert.equal(written[0].withoutResponse, false);
});

test('write failures reported by the peripheral are rejected', async () => {
    const {Microbit} = load();
    const client = clientOf(Microbit);
    client._characteristics.ledText = {
        write(_data, _withoutResponse, callback) { callback(new Error('Write rejected')); }
    };
    await assert.rejects(client.write('ledText', Buffer.from('HI')), /Write rejected/);
});

test('writes fail after close and after a recorded error', async () => {
    const {Microbit} = load();
    const client = clientOf(Microbit);
    client._characteristics.ledText = {
        write(_data, _withoutResponse, callback) { callback(null); }
    };
    client._closed = true;
    await assert.rejects(client.write('ledText', Buffer.from('HI')), /closed/);
    client._closed = false;
    client._error = new Error('micro:bit disconnected.');
    await assert.rejects(client.write('ledText', Buffer.from('HI')), /disconnected/);
});

test('disconnect rejects an in-flight write without waiting for the write timeout', async () => {
    const {Microbit} = load();
    const client = clientOf(Microbit);
    let callback;
    client._characteristics.ledText = {
        write(_data, _withoutResponse, handler) { callback = handler; }
    };
    const pending = client.write('ledText', Buffer.from('HI'));
    const error = new Error('micro:bit disconnected.');
    client._error = error;
    client._discardDevice(error);
    await assert.rejects(pending, /disconnected/);
    assert.equal(client._pendingOperations.size, 0);
    callback(null);
    await assert.rejects(client.write('ledText', Buffer.from('HI')), /disconnected/);
});

test('disconnect rejects an in-flight notification instead of returning cached data', async () => {
    const {Microbit} = load();
    const client = clientOf(Microbit);
    const characteristic = new EventEmitter();
    characteristic.uuid = Microbit.GATT_PROFILE.microbit.button.characteristics.buttonAState.uuid.toLowerCase();
    characteristic.subscribe = callback => {
        callback(null);
        characteristic.emit('data', Buffer.from([1]), true);
    };
    client._onCharacteristicsDiscover([characteristic], Microbit.GATT_PROFILE.microbit.button);
    const pending = client.getNotify('buttonAState');
    const error = new Error('micro:bit disconnected.');
    client._error = error;
    client._discardDevice(error);
    await assert.rejects(pending, /disconnected/);
    assert.equal(characteristic.listenerCount('data'), 0);
    assert.equal(Object.keys(client._data).length, 0);
});

test('service discovery completes only after every known service reports its characteristics', () => {
    const {Microbit, noble, logs} = load();
    const client = clientOf(Microbit);
    client._targetName = 'BBC micro:bit [test]';
    const profile = Microbit.GATT_PROFILE.microbit.button;
    const characteristic = {uuid: profile.characteristics.buttonAState.uuid.toLowerCase(), properties: ['read', 'notify']};
    let deliver;
    const service = {uuid: profile.uuid.toLowerCase(), discoverCharacteristics: (_uuids, callback) => { deliver = callback; }};
    const peripheral = new EventEmitter();
    peripheral.advertisement = {localName: client._targetName};
    peripheral.connect = callback => callback(null);
    peripheral.discoverServices = (_uuids, callback) => callback(null, [service]);
    noble.stopScanning = callback => callback(null);
    client._onDiscover(peripheral);
    assert.equal(client.discovered, false);
    deliver(null, [characteristic]);
    assert.equal(client.discovered, true);
    // Values created inside the vm context are copied before comparing.
    assert.deepEqual([...client.notifiableCharacteristics()], ['buttonAState']);
    // Discovery logs one summary line, not a line for every service and characteristic.
    assert.deepEqual(logs.filter(line => /service|characteristic/.test(line)),
        ['micro:bit connected; discovering services.', 'service discovery complete: 1 services, 1 characteristics']);
});

test('the UART service is discovered as uartTx and uartRx', () => {
    const {Microbit, noble} = load();
    const client = clientOf(Microbit);
    client._targetName = 'BBC micro:bit [test]';
    const uart = Microbit.GATT_PROFILE.microbit.uart;
    assert.deepEqual(Object.keys(uart.characteristics), ['uartTx', 'uartRx']);
    const tx = {uuid: '6e400002b5a3f393e0a9e50e24dcca9e', properties: ['indicate']};
    const rx = {uuid: '6e400003b5a3f393e0a9e50e24dcca9e', properties: ['write', 'writeWithoutResponse']};
    const service = {uuid: uart.uuid.toLowerCase(), discoverCharacteristics: (_uuids, callback) => callback(null, [tx, rx])};
    const peripheral = new EventEmitter();
    peripheral.advertisement = {localName: client._targetName};
    peripheral.connect = callback => callback(null);
    peripheral.discoverServices = (_uuids, callback) => callback(null, [service]);
    noble.stopScanning = callback => callback(null);
    client._onDiscover(peripheral);
    assert.equal(client._characteristics.uartTx, tx);
    assert.equal(client._characteristics.uartRx, rx);
    assert.deepEqual([...client.notifiableCharacteristics()], ['uartTx']);
});

test('waiting with no required characteristic waits for the whole discovery', async () => {
    const {Microbit} = load();
    const client = clientOf(Microbit);
    await assert.rejects(client.waitReady(1, []), /Timed out waiting for service discovery/);
    client._servicesDiscovered = true;
    client._discoveryPending = 0;
    await client.waitReady(1, []);
});

test('only notify or indicate characteristics are reported as notifiable', () => {
    const {Microbit} = load();
    const client = clientOf(Microbit);
    client._characteristics.ledText = {properties: ['write']};
    client._characteristics.magnetometerCalibration = {properties: ['read', 'write', 'indicate']};
    client._characteristics.buttonAState = {properties: ['read', 'notify']};
    assert.deepEqual([...client.notifiableCharacteristics()].sort(), ['buttonAState', 'magnetometerCalibration']);
});

test('subscribe forwards each notification to onNotification without waiting for data', async () => {
    const {Microbit} = load();
    const client = clientOf(Microbit);
    const characteristic = new EventEmitter();
    characteristic.uuid = Microbit.GATT_PROFILE.microbit.button.characteristics.buttonAState.uuid.toLowerCase();
    characteristic.subscribe = callback => callback(null);
    client._onCharacteristicsDiscover([characteristic], Microbit.GATT_PROFILE.microbit.button);
    const seen = [];
    client.onNotification = (name, data) => seen.push([name, data[0]]);
    await client.subscribe('buttonAState');
    characteristic.emit('data', Buffer.from([2]), true);
    characteristic.emit('data', Buffer.from([9]), false);
    assert.deepEqual(seen, [['buttonAState', 2]]);
});

test('unexpected disconnect calls onDisconnect once', () => {
    const {Microbit, noble} = load();
    const client = clientOf(Microbit);
    client._targetName = 'BBC micro:bit [test]';
    const peripheral = new EventEmitter();
    peripheral.advertisement = {localName: client._targetName};
    peripheral.connect = callback => callback(null);
    peripheral.discoverServices = (_uuids, callback) => callback(null, []);
    noble.stopScanning = callback => callback(null);
    const reasons = [];
    client.onDisconnect = error => reasons.push(error.message);
    client._onDiscover(peripheral);
    peripheral.emit('disconnect');
    peripheral.emit('disconnect');
    assert.deepEqual(reasons, ['micro:bit disconnected.']);
});

test('only the new session connects when a lost micro:bit is found again', () => {
    const {Microbit, noble} = load();
    const name = 'BBC micro:bit [test]';
    let connects = 0;
    const peripheral = new EventEmitter();
    peripheral.advertisement = {localName: name};
    peripheral.connect = callback => { connects++; callback(null); };
    peripheral.discoverServices = (_uuids, callback) => callback(null, []);
    noble.stopScanning = callback => callback(null);
    const lost = new Microbit(name);
    noble.emit('discover', peripheral);
    assert.equal(connects, 1);
    peripheral.emit('disconnect');
    assert.deepEqual(noble.eventNames(), [], 'the lost session receives nothing more from noble');
    const next = new Microbit(name);
    noble.emit('discover', peripheral);
    assert.equal(connects, 2);
    assert.equal(lost._target, null);
    assert.equal(next._target, peripheral);
    assert.equal(peripheral.listenerCount('disconnect'), 1);
});

test('after a failed write noble is not called until it reports the disconnect', async () => {
    const {Microbit, noble} = load();
    const name = 'BBC micro:bit [test]';
    let disconnects = 0;
    const peripheral = new EventEmitter();
    Object.assign(peripheral, {
        advertisement: {localName: name},
        state: 'connected',
        connect: callback => callback(null),
        discoverServices: (_uuids, callback) => callback(null, []),
        async disconnectAsync() { disconnects++; }
    });
    noble.stopScanning = callback => callback(null);
    const lose = () => {
        const client = new Microbit(name);
        noble.emit('discover', peripheral);
        const writes = [];
        client._characteristics.uartRx = {write: (data, _noResponse, callback) => {
            writes.push(data);
            callback(new Error('status: 3'));
        }};
        return {client, writes};
    };
    const tick = () => new Promise(resolve => setImmediate(resolve));

    // the next write and the close both wait, then find the link lost
    const {client, writes} = lose();
    await assert.rejects(client.write('uartRx', 1), /status: 3/);
    const next = assert.rejects(client.write('uartRx', 2), /disconnected/);
    await tick();
    assert.deepEqual(writes, [1]);
    peripheral.emit('disconnect');
    await next;
    assert.deepEqual(writes, [1]);

    const other = lose();
    await assert.rejects(other.client.write('uartRx', 1), /status: 3/);
    const closing = other.client.close(false);
    await tick();
    assert.equal(disconnects, 0);
    peripheral.emit('disconnect');
    await closing;
    assert.equal(disconnects, 0, 'noble has already cleaned up');
});

test('an error on a live link delays the next call only for a while', async () => {
    const {Microbit} = load();
    const client = clientOf(Microbit);
    client._target = {};
    client._operationFailed();
    const started = Date.now();
    client._characteristics.uartRx = {write: (_data, _noResponse, callback) => callback(null)};
    assert.equal(await client.write('uartRx', 1), 0);
    assert.ok(Date.now() - started >= 2900);
    assert.equal(client._settling, null);
});

test('a connection with the adapter off fails with the adapter state', async () => {
    const {Microbit, noble} = load();
    noble.state = 'poweredOff';
    const client = new Microbit('BBC micro:bit [test]');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(client._error.message, /within 5 seconds: poweredOff/);
});
