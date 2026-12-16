'use strict';

const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const test = require('node:test');

const BLE = require('../src/jtDevice/jtDevBLE');

const NAME = 'BBC micro:bit [test]';

// Fake jtDevMicrobit: records calls and lets each test decide the outcome.
function fakeMicrobit(behavior = {}) {
    const instances = [];
    class FakeMicrobit {
        constructor(name) {
            this.name = name;
            this.calls = [];
            this.closed = false;
            this.onNotification = null;
            this.onDisconnect = null;
            instances.push(this);
        }
        async waitReady(timeout, required) {
            this.calls.push(['waitReady', timeout, required]);
            if (behavior.waitReady) await behavior.waitReady(this);
        }
        notifiableCharacteristics() {
            return behavior.notifiable || ['buttonAState', 'magnetometerCalibration'];
        }
        async subscribe(characteristic) {
            this.calls.push(['subscribe', characteristic]);
            if (behavior.subscribe) await behavior.subscribe(characteristic);
        }
        async read(characteristic) {
            this.calls.push(['read', characteristic]);
            return Buffer.from([0x52, 0x01]);
        }
        async write(characteristic, data) {
            this.calls.push(['write', characteristic, data.toString('hex')]);
        }
        async close(stopAdapter) {
            this.calls.push(['close', stopAdapter]);
            this.closed = true;
        }
    }
    return {FakeMicrobit, instances};
}

function createHost(behavior, {state = 'poweredOn'} = {}) {
    const sent = [];
    const exits = [];
    const {FakeMicrobit, instances} = fakeMicrobit(behavior);
    const noble = new EventEmitter();
    noble.state = state;
    noble._bindings = new (class NobleWinrt {})();
    const host = new BLE({
        send: message => sent.push(message),
        loadNoble: () => noble,
        loadMicrobit: () => FakeMicrobit,
        exit: code => exits.push(code)
    });
    return {host, sent, instances, noble, exits};
}

test('connect waits for full discovery and subscribes every notifiable characteristic before succeeding', async () => {
    const {host, sent, instances} = createHost();
    await host.handle({id: 1, type: 'connect', params: {name: NAME, timeoutMs: 1234}});
    const client = instances[0];
    assert.deepEqual(client.calls, [
        ['waitReady', 1234, []],
        ['subscribe', 'buttonAState'],
        ['subscribe', 'magnetometerCalibration']
    ]);
    assert.equal(sent[0].ok, true);
    assert.deepEqual(sent[0].result.subscribed, ['buttonAState', 'magnetometerCalibration']);
    assert.deepEqual(host.status(), {connected: true, name: NAME, busy: null});
});

test('connect subscribes only to the buttons, the calibration result and the requested events', async () => {
    const {host, sent, instances} = createHost({
        notifiable: ['serviceChanged', 'buttonAState', 'buttonBState', 'magnetometerData',
            'magnetometerBearing', 'magnetometerCalibration', 'accelerometerData', 'microbitEvent']
    });
    await host.handle({id: 1, type: 'connect', params: {name: NAME}});
    const subscribed = ['buttonAState', 'buttonBState', 'magnetometerCalibration', 'microbitEvent'];
    assert.deepEqual(instances[0].calls.filter(call => call[0] === 'subscribe').map(call => call[1]), subscribed);
    assert.deepEqual(sent[0].result.subscribed, subscribed);
});

test('connect leaves the events unsubscribed on a micro:bit with UART, for the memory of a V1', async () => {
    const {host, sent, instances} = createHost({
        notifiable: ['buttonAState', 'microbitEvent', 'uartTx']
    });
    await host.handle({id: 1, type: 'connect', params: {name: NAME}});
    const subscribed = ['buttonAState', 'uartTx'];
    assert.deepEqual(instances[0].calls.filter(call => call[0] === 'subscribe').map(call => call[1]), subscribed);
    assert.deepEqual(sent[0].result.subscribed, subscribed);
});

test('connect rejects names that are not micro:bit advertisement names', async () => {
    const {host, sent, instances} = createHost();
    await host.handle({id: 1, type: 'connect', params: {name: 'Tello'}});
    assert.equal(sent[0].ok, false);
    assert.match(sent[0].error, /micro:bit advertisement name/);
    assert.equal(instances.length, 0);
});

test('a failed subscription closes the client and leaves the host disconnected', async () => {
    const {host, sent, instances} = createHost({
        subscribe: async characteristic => {
            if (characteristic === 'magnetometerCalibration') throw new Error('Subscription denied');
        }
    });
    await host.handle({id: 1, type: 'connect', params: {name: NAME}});
    assert.equal(sent[0].ok, false);
    assert.match(sent[0].error, /Subscription denied/);
    assert.equal(instances[0].closed, true);
    assert.equal(host.status().connected, false);
});

test('connect tries once more when the micro:bit drops the link during setup', async () => {
    let attempts = 0;
    const {host, sent, instances} = createHost({
        waitReady: async () => {
            attempts += 1;
            if (attempts === 1) {
                const error = new Error('micro:bit disconnected.');
                error.code = 'MICROBIT_DISCONNECTED';
                throw error;
            }
        }
    });
    await host.handle({id: 1, type: 'connect', params: {name: NAME}});
    assert.equal(instances.length, 2);
    assert.equal(instances[0].closed, true);
    assert.equal(instances[1].closed, false);
    assert.equal(sent[0].ok, true);
    assert.deepEqual(sent[0].result, {name: NAME, subscribed: ['buttonAState', 'magnetometerCalibration']});
    assert.equal(host.status().connected, true);
});

test('connect gives up after the second dropped link', async () => {
    const {host, sent, instances} = createHost({
        waitReady: async () => {
            const error = new Error('micro:bit disconnected.');
            error.code = 'MICROBIT_DISCONNECTED';
            throw error;
        }
    });
    await host.handle({id: 1, type: 'connect', params: {name: NAME}});
    assert.equal(instances.length, 2);
    assert.equal(sent[0].ok, false);
    assert.match(sent[0].error, /micro:bit disconnected/);
    assert.equal(host.status().connected, false);
});

test('connect does not retry other failures', async () => {
    const {host, sent, instances} = createHost({
        waitReady: async () => {
            throw new Error('Timed out waiting for service discovery.');
        }
    });
    await host.handle({id: 1, type: 'connect', params: {name: NAME}});
    assert.equal(instances.length, 1);
    assert.equal(sent[0].ok, false);
});

test('a second connect is refused while connected', async () => {
    const {host, sent} = createHost();
    await host.handle({id: 1, type: 'connect', params: {name: NAME}});
    await host.handle({id: 2, type: 'connect', params: {name: NAME}});
    assert.equal(sent[1].ok, false);
    assert.match(sent[1].error, /Already connected/);
});

test('scan and connect are not run at the same time', async () => {
    let release;
    const {host, sent} = createHost({waitReady: () => new Promise(resolve => { release = resolve; })});
    const connecting = host.handle({id: 1, type: 'connect', params: {name: NAME}});
    await host.handle({id: 2, type: 'scan', params: {seconds: 1}});
    assert.equal(sent[0].ok, false);
    assert.match(sent[0].error, /busy: connect/);
    release();
    await connecting;
});

test('notifications and unexpected disconnects are posted as events', async () => {
    const {host, sent, instances} = createHost();
    await host.handle({id: 1, type: 'connect', params: {name: NAME}});
    const client = instances[0];
    client.onNotification('buttonAState', Buffer.from([1]));
    client.onDisconnect(new Error('micro:bit disconnected.'));
    client.onNotification('buttonAState', Buffer.from([0]));
    assert.deepEqual(sent.slice(1), [
        {event: 'notification', name: NAME, characteristic: 'buttonAState', hex: '01'},
        {event: 'disconnected', name: NAME, reason: 'micro:bit disconnected.'}
    ]);
    assert.equal(host.status().connected, false);
});

test('read and write relay GATT values as hex', async () => {
    const {host, sent, instances} = createHost();
    await host.handle({id: 1, type: 'connect', params: {name: NAME}});
    await host.handle({id: 2, type: 'read', params: {characteristic: 'magnetometerBearing'}});
    await host.handle({id: 3, type: 'write', params: {characteristic: 'ledText', hex: '4849'}});
    assert.deepEqual(sent[1], {id: 2, ok: true, result: {hex: '5201'}});
    assert.deepEqual(sent[2], {id: 3, ok: true, result: {written: 2}});
    assert.deepEqual(instances[0].calls.at(-1), ['write', 'ledText', '4849']);
});

test('invalid hex and requests without a connection fail', async () => {
    const {host, sent} = createHost();
    await host.handle({id: 1, type: 'read', params: {characteristic: 'buttonAState'}});
    await host.handle({id: 2, type: 'connect', params: {name: NAME}});
    await host.handle({id: 3, type: 'write', params: {characteristic: 'ledText', hex: 'abc'}});
    await host.handle({id: 4, type: 'nope'});
    assert.match(sent[0].error, /not connected/);
    assert.match(sent[2].error, /even-length hex/);
    assert.match(sent[3].error, /Unknown request: nope/);
});

test('disconnect closes the client without stopping the adapter', async () => {
    const {host, sent, instances} = createHost();
    await host.handle({id: 1, type: 'connect', params: {name: NAME}});
    await host.handle({id: 2, type: 'disconnect'});
    assert.deepEqual(sent[1].result, {disconnected: true, name: NAME});
    assert.deepEqual(instances[0].calls.at(-1), ['close', false]);
    await host.handle({id: 3, type: 'disconnect'});
    assert.deepEqual(sent[2].result, {disconnected: false, name: null});
});

test('scan reports micro:bit names only', async () => {
    const {host, sent, noble} = createHost();
    noble.startScanningAsync = async () => {
        noble.emit('discover', {advertisement: {localName: 'BBC micro:bit [pogot]'}});
        noble.emit('discover', {advertisement: {localName: 'Other device'}});
        noble.emit('discover', {advertisement: {}});
    };
    let stopped = false;
    noble.stopScanningAsync = async () => { stopped = true; };
    await host.handle({id: 1, type: 'scan', params: {seconds: 1}});
    assert.deepEqual(sent[0].result, {names: ['BBC micro:bit [pogot]']});
    assert.equal(stopped, true);
    assert.equal(noble.listenerCount('discover'), 0);
});

test('probeNoble reports the binding without scanning', () => {
    const {host} = createHost();
    assert.deepEqual(host.probeNoble(), {loaded: true, binding: 'NobleWinrt'});
});

test('the process ends once when a powered-on adapter is turned off', () => {
    const {host, noble, exits} = createHost();
    host.probeNoble();
    noble.state = 'poweredOff';
    noble.emit('stateChange', 'poweredOff');
    noble.emit('stateChange', 'poweredOff');
    assert.deepEqual(exits, [0]);
});

test('an adapter that is off from the start does not end the process until it has been on', () => {
    const {host, noble, exits} = createHost({}, {state: 'unknown'});
    host.probeNoble();
    noble.emit('stateChange', 'poweredOff');
    noble.emit('stateChange', 'unknown');
    assert.deepEqual(exits, []);
    noble.emit('stateChange', 'poweredOn');
    noble.emit('stateChange', 'unsupported');
    assert.deepEqual(exits, [0]);
});

test('without an adapter the process ends after a failed connection, so that the next one looks again', async () => {
    const fail = async state => {
        const {host, sent, exits} = createHost({
            waitReady: async () => { throw new Error(`Bluetooth adapter state: ${state}`); }
        }, {state});
        await host.handle({id: 1, type: 'connect', params: {name: NAME}});
        await host.handle({id: 2, type: 'connect', params: {name: NAME}});
        assert.deepEqual(sent.map(message => message.ok), [false, false]);
        assert.deepEqual(exits, [], 'the response is sent first');
        await new Promise(resolve => setTimeout(resolve, 300));
        return exits;
    };
    assert.deepEqual(await fail('unsupported'), [0]);
    assert.deepEqual(await fail('poweredOff'), [], 'noble reports when an adapter is turned on');
});

test('noble is watched once even when it is loaded many times', async () => {
    const {host, noble} = createHost();
    host.probeNoble();
    await host.handle({id: 1, type: 'connect', params: {name: NAME}});
    host.probeNoble();
    assert.equal(noble.listenerCount('stateChange'), 1);
});
