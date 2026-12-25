const assert = require('node:assert/strict');
const {EventEmitter, once} = require('node:events');
const Module = require('node:module');
const path = require('node:path');
const {PassThrough} = require('node:stream');
const test = require('node:test');
const WebSocket = require('ws');

const repeaterPath = require.resolve('../src/jtWebSockRepeater');
const {readMeshPackets, parseMeshMessage} = require('../src/jtMesh');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(predicate) {
    for (let count = 0; count < 200; count++) {
        if (predicate()) return;
        await delay(10);
    }
    throw new Error('Timed out waiting for the repeater');
}

async function createRepeater(t, overrides = {}, {runSequencer = false, ble = null} = {}) {
    const meshSocket = new EventEmitter();
    const originalLoad = Module._load;
    const mocks = {
        './jtWiFi': class {
            constructor() { this.event = new EventEmitter(); }
        },
        './jtSleep': Object.assign(delay, {
            wait: async (timeout, interval, predicate, terminate = async () => false) => {
                for (let elapsed = 0; timeout === 0 || elapsed < timeout; elapsed += interval) {
                    await delay(interval);
                    if (await predicate()) return true;
                    if (await terminate()) return false;
                }
                return false;
            }
        }),
        './jtShell': {jtShell: {}},
        './jtDebugConsole': {logger: {}},
        './jtMesh': {meshServer: {}, readMeshPackets, parseMeshMessage},
        './jtNetUtil': class {},
        net: {createConnection: () => meshSocket}
    };
    Object.assign(mocks, overrides);
    Module._load = function(request, parent, ...args) {
        if (parent && parent.filename === repeaterPath && Object.hasOwn(mocks, request)) {
            return mocks[request];
        }
        return originalLoad.call(this, request, parent, ...args);
    };
    delete require.cache[repeaterPath];
    let Repeater;
    try {
        Repeater = require(repeaterPath);
    } finally {
        Module._load = originalLoad;
    }

    const repeater = new Repeater({app: {getAppPath: () => '.'}, ble});
    const logs = [];
    repeater._portComm = 0;
    repeater.log = (...args) => logs.push(args.join(' '));
    let sequencer;
    const start = repeater.start.bind(repeater);
    repeater.start = runSequencer ? () => {
        sequencer = start();
        return sequencer;
    } : () => {};
    let stopped = false;
    repeater.stop = async () => {
        repeater._watchdogTerminater = true;
        stopped = true;
    };
    assert.equal(await repeater.init(), true);
    const server = repeater._commServ;
    const clients = [];
    let closed = false;
    server.on('close', () => { closed = true; });
    t.after(async () => {
        repeater._requestQue.length = 0;
        repeater._watchdogTerminater = true;
        for (const client of clients) client.terminate();
        if (!closed) {
            const serverClosed = once(server, 'close');
            server.close();
            await serverClosed;
        }
        if (sequencer) await sequencer;
    });

    async function connect() {
        const client = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
        clients.push(client);
        await once(client, 'open');
        return client;
    }
    return {repeater, server, logs, meshSocket, connect, isStopped: () => stopped};
}

test('Mesh messages split or joined by TCP reach the helper whole', async t => {
    const {repeater, meshSocket, connect} = await createRepeater(t);
    const client = await connect();
    await repeater.connectToMesh({});
    const packet = text => {
        const body = Buffer.from(text);
        const result = Buffer.alloc(4 + body.length);
        result.writeInt32BE(body.length);
        body.copy(result, 4);
        return result;
    };
    const received = [];
    client.on('message', message => received.push(JSON.parse(message)));
    const joined = Buffer.concat([packet('sensor-update "a b" "1 2" "empty" ""'), packet('broadcast "go now"')]);
    meshSocket.emit('data', joined.subarray(0, 10));
    meshSocket.emit('data', joined.subarray(10));
    await waitFor(() => received.length === 3);
    assert.deepEqual(received.map(({message, key, value}) => [message, key, value]), [
        ['sensor-update', 'a b', '1 2'], ['sensor-update', 'empty', ''], ['broadcast', 'go now', null]
    ]);
});

test('Mesh start returns one network information snapshot', async t => {
    let lookups = 0;
    const {repeater} = await createRepeater(t, {
        './jtMesh': {meshServer: {start: async () => true}},
        './jtNetUtil': class {
            getIP() {
                lookups++;
                return {address: ['192.0.2.1'], toString: '192.0.2.1 (ethernet)'};
            }
        }
    });
    repeater.connectToMesh = async () => {};
    const response = await repeater.execMeshCommand({command: 'start'});
    assert.equal(response.result, true);
    assert.equal(response.message, '192.0.2.1 (ethernet)');
    assert.equal(lookups, 1);
});

test('device information is kept, replaced on request, and removed', async t => {
    const {repeater} = await createRepeater(t);
    const tello = {name: 'D2D555', ssid: 'TELLO-D2D555', mac: 'D2D555'};
    repeater.addDeviceInfo(tello);
    repeater.addDeviceInfo({...tello, mac: 'other'});
    assert.equal(repeater._device.mac, 'D2D555', 'an existing device is kept');
    repeater.addDeviceInfo({...tello, mac: 'other'}, true);
    assert.equal(repeater._device.mac, 'other', 'an existing device is replaced on request');
    assert.equal(repeater._devices.filter(device => device.name === tello.name).length, 1);
    assert.equal(repeater.removeDeviceInfo(tello.name), true);
    assert.equal(repeater._device.name, null);
    assert.equal(repeater._devices.some(device => device.name === tello.name), false);
    assert.equal(repeater.removeDeviceInfo(tello.name), false);
});

test('only clients on this PC that are not other web sites are accepted', async t => {
    const {server, logs, connect} = await createRepeater(t);
    const {address, port} = server.address();
    assert.equal(address, '127.0.0.1');

    const request = origin => new Promise(resolve => {
        const client = new WebSocket(`ws://127.0.0.1:${port}/jtS3H`, {headers: {Origin: origin}});
        client.on('open', () => { client.terminate(); resolve('open'); });
        client.on('error', error => resolve(error.message));
    });
    for (const origin of ['file://', 'http://localhost:8601', 'http://127.0.0.1:8601',
        'http://[::1]:8601', 'https://localhost']) {
        assert.equal(await request(origin), 'open', origin);
    }
    for (const origin of ['https://example.com', 'http://localhost.example.com', 'http://localhost@example.com',
        'http://192.0.2.1:8601', 'null', '', 'file://server']) {
        assert.match(await request(origin), /401/, origin);
    }
    assert.ok(logs.some(line => line.includes('rejected a client from https://example.com')));

    // Clients other than browsers do not send Origin.
    await connect();
});

test('text requests preserve colons and return the existing JSON response', async t => {
    const {repeater, connect} = await createRepeater(t);
    const client = await connect();
    client.send('42:module:sync:unknown:温度');
    await waitFor(() => repeater.requestQue.length === 1);
    const request = repeater.request;
    assert.equal(request.command, 'unknown:温度');
    const message = once(client, 'message');
    await repeater.handleCommands(request);
    assert.deepEqual(JSON.parse((await message)[0]), {
        commID: 42, result: false, message: 'not understand'
    });

    const asyncMessage = once(client, 'message');
    client.send('43:module:async:terminate');
    assert.deepEqual(JSON.parse((await asyncMessage)[0]), {
        commID: 43, result: true, message: 'OK'
    });
});

test('binary messages are logged and ignored without closing the connection', async t => {
    const {repeater, logs, connect} = await createRepeater(t);
    const client = await connect();
    client.send(Buffer.from('1:module:sync:terminate'));
    await waitFor(() => logs.some(line => line.includes('binary message')));
    assert.equal(repeater.requestQue.length, 0);
    assert.equal(client.readyState, WebSocket.OPEN);

    const message = once(client, 'message');
    client.send('2:module:async:terminate');
    assert.deepEqual(JSON.parse((await message)[0]), {
        commID: 2, result: true, message: 'OK'
    });
});

test('Mesh notifications retain their existing JSON format', async t => {
    const {repeater, meshSocket, connect} = await createRepeater(t);
    const client = await connect();
    await repeater.connectToMesh({});
    const text = Buffer.from('sensor-update \"temperature\" 23');
    const packet = Buffer.alloc(4 + text.length);
    packet.writeInt32BE(text.length);
    text.copy(packet, 4);
    const message = once(client, 'message');
    meshSocket.emit('data', packet);
    assert.deepEqual(JSON.parse((await message)[0]), {
        commID: -1, result: true, message: 'sensor-update',
        key: 'temperature', value: '23'
    });
});

test('logs hide the password of the Tello Wi-Fi commands', async t => {
    const {repeater, logs, connect} = await createRepeater(t, {}, {runSequencer: true});
    const {maskSecrets} = repeater.constructor;
    assert.equal(maskSecrets('wifi TELLO-ABC pass word'), 'wifi TELLO-ABC ***');
    assert.equal(maskSecrets('ap HomeAP secret'), 'ap HomeAP ***');
    assert.equal(maskSecrets('wifi?'), 'wifi?');
    assert.equal(maskSecrets('wifi TELLO-ABC'), 'wifi TELLO-ABC');
    assert.equal(maskSecrets('takeoff'), 'takeoff');

    const client = await connect();
    const message = once(client, 'message');
    client.send('1:tello:sync:ap HomeAP secret');
    await message;
    assert.ok(logs.some(line => line.includes('ap HomeAP ***')));
    assert.ok(logs.every(line => !line.includes('secret')));
});

test('Mesh notifications reach every connected client', async t => {
    const {repeater, meshSocket, connect} = await createRepeater(t);
    const first = await connect();
    const second = await connect();
    await repeater.connectToMesh({});
    const text = Buffer.from('broadcast "go"');
    const packet = Buffer.alloc(4 + text.length);
    packet.writeInt32BE(text.length);
    text.copy(packet, 4);
    const messages = [once(first, 'message'), once(second, 'message')];
    meshSocket.emit('data', packet);
    for (const message of await Promise.all(messages)) {
        assert.deepEqual(JSON.parse(message[0]), {
            commID: -1, result: true, message: 'broadcast', key: 'go', value: null
        });
    }

    // the remaining client still receives after the last one leaves
    const secondClosed = once(second, 'close');
    second.close();
    await secondClosed;
    await waitFor(() => repeater._commServ.clients.size === 1);
    const message = once(first, 'message');
    meshSocket.emit('data', packet);
    assert.equal(JSON.parse((await message)[0]).key, 'go');
});

test('closing the repeater disconnects all clients and runs server cleanup', async t => {
    const {repeater, server, connect, isStopped} = await createRepeater(t);
    const first = await connect();
    const second = await connect();
    const firstClosed = once(first, 'close');
    const secondClosed = once(second, 'close');
    const serverClosed = once(server, 'close');
    repeater.close();
    await Promise.all([firstClosed, secondClosed, serverClosed]);
    assert.equal(isStopped(), true);
});

for (const closing of ['older', 'newer']) {
    test(`closing the ${closing} helper connection keeps the other client's sequencer and sockets alive`, async t => {
        const {repeater, connect, logs} = await createRepeater(t, {}, {runSequencer: true});
        const first = await connect();
        const second = await connect();
        let socketCloses = 0;
        repeater._device.socket = {ready: true, close() { socketCloses++; }};
        repeater._device.status = {ready: true, close() { socketCloses++; }};
        const disconnected = closing === 'older' ? first : second;
        const remaining = closing === 'older' ? second : first;
        const closed = once(disconnected, 'close');
        disconnected.close();
        await closed;
        await waitFor(() => logs.includes('commsock connection close'));
        const response = once(remaining, 'message');
        remaining.send('42:module:sync:terminate');
        await Promise.race([
            response,
            delay(1000).then(() => { throw new Error('Remaining helper client received no reply'); })
        ]);
        assert.deepEqual(JSON.parse((await response)[0]), {commID: 42, result: true, message: 'OK'});
        assert.equal(socketCloses, 0);
        assert.equal(repeater._commServ.connected, true);
        // Avoid leaving a fake asynchronous close pending during teardown.
        repeater._device.socket = undefined;
        repeater._device.status = undefined;
    });
}

test('closing waits for leaving the device network without disconnecting Wi-Fi itself', async t => {
    const {repeater} = await createRepeater(t);
    const calls = [];
    let release;
    repeater.stop = Object.getPrototypeOf(repeater).stop;
    repeater.stopStreamViewer = async () => {};
    repeater._wifi.disconnect = async () => calls.push('disconnect');
    repeater._wifi.leaveDevice = ssid => {
        calls.push(['leave', ssid]);
        return new Promise(resolve => { release = resolve; });
    };
    let closed = false;
    const closing = repeater.close().then(() => { closed = true; });
    assert.equal(repeater.close(), repeater._closing);
    await waitFor(() => release);
    await delay(20);
    assert.equal(closed, false);
    release();
    await closing;
    assert.deepEqual(calls, [['leave', undefined]]);
});

test('the disconnect command leaves the selected device network', async t => {
    const {repeater} = await createConnectionRepeater(t);
    const calls = [];
    repeater.stop = async ssid => calls.push(ssid);
    repeater.restart = async () => {};
    repeater._wifi.connectionState.network.ssid = 'Tello';
    const response = await repeater.execModuleCommand({command: 'disconnect'});
    assert.equal(response.message, 'disconnected');
    assert.deepEqual(calls, ['Tello']);
});

test('the sequencer skips queued requests from a disconnected client and continues serving others', async t => {
    const {repeater, connect, logs} = await createRepeater(t, {}, {runSequencer: true});
    const first = await connect();
    const second = await connect();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    t.after(() => release());
    const executed = [];
    repeater.execModuleCommand = async request => {
        executed.push(request.commID);
        if (request.commID === '1') await gate;
        return {...request, result: true, message: 'OK'};
    };
    first.send('1:module:sync:terminate');
    await waitFor(() => executed.length === 1);
    second.send('2:module:sync:terminate');
    await waitFor(() => repeater.requestQue.length === 1);
    second.close();
    await waitFor(() => logs.includes('commsock connection close'));
    release();
    await waitFor(() => repeater.requestQue.length === 0);
    const response = once(first, 'message');
    first.send('3:module:sync:terminate');
    await Promise.race([
        response,
        delay(1000).then(() => { throw new Error('Sequencer did not continue after a client closed'); })
    ]);
    await waitFor(() => executed.includes('3'));
    assert.deepEqual(executed, ['1', '3']);
});

async function createConnectionRepeater(t, {
    reachable = true, bindError = false, realSockets = false, onPing = null, known = false, results = [], visible = true,
    adapter = true, networks = 1
} = {}) {
    const sockets = [];
    let connectCalls = 0;
    const wifiCalls = [];
    class WiFi {
        constructor() {
            this.event = new EventEmitter();
            this.connectionState = adapter
                ? {success: true, connected: true, network: {ssid: 'Internet', ip: null, host: null}}
                : {success: false, msg: 'no Wi-Fi interface found', connected: false, network: {ssid: null, ip: null, host: null}};
        }
        async refreshIfaceState() {}
        isConnectedToInfraAP() { return known; }
        async connectToInfraAP() { wifiCalls.push('infra'); }
        forgetUnusedInfraAP() { return !known; }
        async recallDevice(ssid) { return known ? {ssid, mac: '60:60:1f:d2:d5:55'} : null; }
        async init() { wifiCalls.push('scan'); return adapter ? networks : 0; }
        async lookup(ssid) { return visible ? {ssid, mac: '60:60:1f:d2:d5:55'} : false; }
        async connect(network, target, quick) {
            connectCalls++;
            wifiCalls.push(quick ? 'quick connect' : 'connect');
            const result = results.shift();
            if (result) {
                this.connectionState.network.ssid = result;
                return {success: false, msg: 'failed'};
            }
            if (!reachable) return {success: false, msg: 'host unavailable'};
            this.connectionState = {
                connected: true, network: {...network, ip: '192.168.10.1', host: {}}
            };
            return {success: true, msg: 'connected'};
        }
        stop() { this.connectionState.network.host = null; }
    }
    const fixture = await createRepeater(t, {
        './jtWiFi': WiFi,
        './jtNetUtil': class {
            async ping() {
                if (onPing) onPing();
                return {alive: typeof reachable === 'function' ? reachable() : reachable};
            }
        },
        dgram: realSockets ? require('node:dgram') : {createSocket: () => {
            const socket = new EventEmitter();
            socket.bind = port => {
                socket.port = port;
                process.nextTick(() => socket.emit(bindError ? 'error' : 'listening',
                    bindError ? new Error('address already in use') : undefined));
            };
            socket.address = () => ({address: '0.0.0.0', port: socket.port});
            socket.close = callback => {
                socket.closed = true;
                if (callback) process.nextTick(callback);
            };
            sockets.push(socket);
            return socket;
        }}
    });
    const {repeater} = fixture;
    repeater._device = {
        name: 'test', ssid: 'Tello', ip: '192.168.10.1',
        via: {udp: 8889}, downstream: [{udp: 8890}],
        socket: {ready: true, close(callback) { this.closed = true; if (callback) callback(); }},
        status: {ready: true, close(callback) { this.closed = true; if (callback) callback(); }}
    };
    return {...fixture, sockets, getConnectCalls: () => connectCalls, wifiCalls};
}

test('the last device is connected to without a scan, which is the fallback', async t => {
    for (const [name, options, success, expected] of [
        ['new', {}, true, ['scan', 'connect']],
        ['known', {known: true}, true, ['connect']],
        ['known but not joined', {known: true, results: ['Internet']}, true, ['connect', 'scan', 'quick connect']],
        ['known but turned off', {known: true, results: ['Internet'], visible: false}, false,
            ['connect', 'scan', 'infra']],
        ['known but just turned off', {known: true, results: ['Internet', 'Internet']}, false,
            ['connect', 'scan', 'quick connect', 'infra']],
        ['known and joined without a reply', {known: true, results: ['Tello']}, false, ['connect', 'infra']]
    ]) {
        await t.test(name, async t => {
            const {repeater, wifiCalls} = await createConnectionRepeater(t, options);
            assert.equal((await repeater.connect({result: false}, 'test')).result, success);
            assert.deepEqual(wifiCalls, expected);
        });
    }
});

test('a PC without a Wi-Fi adapter is told from one that finds no network', async t => {
    for (const [name, options, expected] of [
        ['no adapter', {adapter: false}, 'Wi-Fi is not available: no Wi-Fi interface found'],
        ['no network', {networks: 0}, 'no Wi-Fi network found']
    ]) {
        await t.test(name, async t => {
            const {repeater, wifiCalls} = await createConnectionRepeater(t, options);
            const response = await repeater.connect({result: false}, 'test');
            assert.equal(response.result, false);
            assert.equal(response.message, expected);
            assert.deepEqual(wifiCalls, ['scan']);
        });
    }
});

test('only losing the device network returns to the network used before it', async t => {
    for (const [name, fromDevice, known, expected] of [
        ['device', true, true, ['infra']],
        ['other network', false, true, []],
        ['device without a network before it', true, false, []]
    ]) {
        await t.test(name, async t => {
            const {repeater, wifiCalls} = await createConnectionRepeater(t, {known});
            repeater._useInfraAP = true;
            assert.equal((await repeater.connect({result: false}, 'test')).result, true);
            wifiCalls.length = 0;
            repeater._wifi.connectionState = {connected: false, network: {ssid: null, host: null, ip: null}};
            repeater._wifi.event.emit('disconnected', fromDevice);
            await repeater._deviceCleanup;
            assert.deepEqual(wifiCalls, expected);
        });
    }
});

test('a different SSID and old sockets cannot make connect return success', async t => {
    const {repeater, getConnectCalls} = await createConnectionRepeater(t, {reachable: false});
    const socket = repeater._device.socket;
    const status = repeater._device.status;
    const result = await repeater.connect({result: false}, 'test');
    assert.equal(result.result, false);
    assert.equal(getConnectCalls(), 1);
    assert.equal(socket.closed, true);
    assert.equal(status.closed, true);
    assert.equal(repeater._device.ip, '');
});

test('Wi-Fi loss closes both sockets and subsequent connect creates fresh sockets', async t => {
    const {repeater, sockets} = await createConnectionRepeater(t);
    const oldSocket = repeater._device.socket;
    const oldStatus = repeater._device.status;
    repeater._wifi.connectionState = {connected: false, network: {ssid: null, host: null, ip: null}};
    repeater._wifi.event.emit('disconnected');
    await waitFor(() => oldSocket.closed && oldStatus.closed);
    const result = await repeater.connect({result: false}, 'test');
    assert.equal(result.result, true);
    assert.equal(sockets.length, 2);
    assert.notEqual(repeater._device.socket, oldSocket);
    assert.notEqual(repeater._device.status, oldStatus);
    assert.deepEqual(repeater._device.status.status, {});
});

test('binary data from Tello is logged in hexadecimal and never taken as a reply', async t => {
    const {repeater, sockets} = await createConnectionRepeater(t);
    const oldSocket = repeater._device.socket;
    repeater._wifi.connectionState = {connected: false, network: {ssid: null, host: null, ip: null}};
    repeater._wifi.event.emit('disconnected');
    await waitFor(() => oldSocket.closed);
    assert.equal((await repeater.connect({result: false}, 'test')).result, true);
    const logs = [];
    repeater.log = (...messages) => logs.push(messages.join(' '));
    const socket = sockets[0];
    assert.equal(repeater._device.socket, socket);
    // seen before the `ok` to `command` on a real Tello, shown as `���V` when taken as text
    const binary = Buffer.from('cc1801b98856', 'hex');
    socket.emit('message', binary);
    socket.emit('message', Buffer.from([0x6f, 0x6b, 0x00]));
    socket.emit('message', Buffer.from('ok'));
    socket.emit('message', Buffer.from('87\r\n'));
    socket.emit('message', Buffer.from('テロ\tSSID'));
    assert.deepEqual(socket.responseQue, ['ok', '87\r\n', 'テロ\tSSID']);
    assert.match(logs[0], /^discard non-text device data: cc1801b98856 \(6 bytes, /);
    assert.match(logs[1], /^discard non-text device data: 6f6b00 \(3 bytes, /);
    socket.emit('message', Buffer.alloc(100, 0xcc));
    assert.match(logs.at(-1), new RegExp(`^discard non-text device data: ${'cc'.repeat(32)} \\(100 bytes, `));
});

test('isAlive never closes the connection even if the host does not reply', async t => {
    const {repeater} = await createConnectionRepeater(t, {reachable: false});
    const {socket, status} = repeater._device;
    const host = {};
    repeater._wifi.connectionState = {
        connected: true, network: {ssid: 'Tello', ip: '192.168.10.1', host}
    };
    assert.equal((await repeater.execModuleCommand({command: 'isAlive'})).result, false);
    repeater._wifi.refreshIfaceState = async () => { throw new Error('netsh failed'); };
    assert.equal((await repeater.execModuleCommand({command: 'isAlive'})).result, false);
    assert.equal(repeater._device.socket, socket);
    assert.equal(repeater._device.status, status);
    assert.ok(!socket.closed && !status.closed);
    assert.equal(repeater._wifi.connectionState.network.host, host);
});

test('isAlive retries a lost ping', async t => {
    for (const [lost, expected] of [[2, true], [3, false]]) {
        await t.test(`${lost} lost`, async t => {
            let pings = 0;
            const {repeater} = await createConnectionRepeater(t, {reachable: () => ++pings > lost});
            repeater._wifi.connectionState = {
                connected: true, network: {ssid: 'Tello', ip: '192.168.10.1', host: {}}
            };
            assert.equal((await repeater.execModuleCommand({command: 'isAlive'})).result, expected);
            assert.equal(pings, 3);
        });
    }
});

test('UDP bind failure is reported instead of a successful connection', async t => {
    const {repeater} = await createConnectionRepeater(t, {bindError: true});
    repeater._device.socket = undefined;
    repeater._device.status = undefined;
    const result = await repeater.connect({result: false}, 'test');
    assert.equal(result.result, false);
    assert.match(result.message, /socket/i);
    assert.equal(repeater._device.socket, undefined);
    assert.equal(repeater._device.status, undefined);
});

test('a late successful ping does not override disconnection during isAlive', async t => {
    const {repeater} = await createConnectionRepeater(t, {
        onPing: () => repeater._wifi.event.emit('disconnected')
    });
    repeater._wifi.connectionState = {
        connected: true, network: {ssid: 'Tello', ip: '192.168.10.1', host: {}}
    };
    const result = await repeater.execModuleCommand({command: 'isAlive'});
    assert.equal(result.result, false);
    assert.equal(repeater._device.socket, undefined);
    assert.equal(repeater._device.status, undefined);
});

test('disconnect releases real UDP ports and reconnect can bind them again', async t => {
    const {repeater} = await createConnectionRepeater(t, {realSockets: true});
    t.after(() => repeater._closeDeviceConnection());
    repeater._wifi.event.emit('disconnected');
    await repeater._deviceCleanup;
    repeater._device.via.udp = 0;
    repeater._device.downstream[0].udp = 0;
    assert.equal((await repeater.connect({result: false}, 'test')).result, true);
    const commandSocket = repeater._device.socket;
    const statusSocket = repeater._device.status;
    repeater._device.via.udp = commandSocket.address().port;
    repeater._device.downstream[0].udp = statusSocket.address().port;
    assert.equal((await repeater.execModuleCommand({command: 'isAlive'})).result, true);
    repeater._wifi.event.emit('disconnected');
    await repeater._deviceCleanup;
    assert.throws(() => commandSocket.address(), {code: 'ERR_SOCKET_DGRAM_NOT_RUNNING'});
    assert.throws(() => statusSocket.address(), {code: 'ERR_SOCKET_DGRAM_NOT_RUNNING'});
    assert.equal((await repeater.connect({result: false}, 'test')).result, true);
    assert.equal(repeater._device.socket.address().port, repeater._device.via.udp);
    assert.equal(repeater._device.status.address().port, repeater._device.downstream[0].udp);
});

async function createViewerRepeater(t, {missing = false, spawnError = null, stopError = null} = {}) {
    const children = [];
    const commands = [];
    const spawns = [];
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', {value: 'win32'});
    t.after(() => Object.defineProperty(process, 'platform', originalPlatform));
    class Shell {
        spawn(executable, args) {
            spawns.push({executable, args});
            const child = new EventEmitter();
            child.pid = 1234 + children.length;
            const viewer = {process: child, stdout: new PassThrough(), stderr: new PassThrough()};
            children.push(viewer);
            process.nextTick(() => {
                if (spawnError) {
                    child.emit('error', spawnError);
                    child.emit('close', -1, null);
                } else {
                    child.emit('spawn');
                }
            });
            return viewer;
        }
        async execPromise(command) {
            commands.push(command);
            if (!stopError) {
                children.at(-1).process.emit('close', 1, null);
            }
            return {error: stopError, stdout: '', stderr: stopError ? 'access denied' : ''};
        }
    }
    const fixture = await createRepeater(t, {
        './jtShell': {jtShell: Shell},
        fs: {
            constants: {F_OK: 0},
            accessSync: () => {
                if (missing) throw new Error('ffplay.exe not found');
            }
        }
    });
    fixture.repeater._device = {ip: '192.168.10.1', port: {udp: 8889}, socket: {send: async () => {}}};
    fixture.repeater.popResponse = async () => 'ok';
    return {...fixture, children, commands, spawns};
}

test('streamon drains output above exec maxBuffer and reuses the viewer', async t => {
    const {repeater, children, spawns, logs} = await createViewerRepeater(t);
    assert.equal((await repeater.sendCommand({command: 'streamon'})).result, true);
    const viewer = children[0];
    for (const name of ['stdout', 'stderr']) {
        for (let count = 0; count < 40; count++) {
            assert.equal(viewer[name].write(Buffer.alloc(65536, 120)), true);
        }
        assert.equal(viewer[name].readableLength, 0);
    }
    assert.equal(logs.filter(line => line.startsWith('ffplay stdout:')).length, 40);
    assert.equal(logs.filter(line => line.startsWith('ffplay stderr:')).length, 40);
    assert.equal((await repeater.sendCommand({command: 'streamon'})).result, true);
    assert.equal(spawns.length, 1);
    assert.equal(spawns[0].executable, path.join('.', 'asset', 'ffplay.exe'));
    assert.ok(spawns[0].args.includes('udp://0.0.0.0:11111'));
    assert.ok(spawns[0].args.includes('-nostats'));
    viewer.process.emit('close', 7, null);
    assert.ok(logs.some(line => line.includes('ffplay failed: exit code 7')));
    await repeater.sendCommand({command: 'streamon'});
    assert.equal(spawns.length, 2);
});

test('streamoff and shutdown stop only the owned viewer tree', async t => {
    const {repeater, commands} = await createViewerRepeater(t);
    await repeater.sendCommand({command: 'streamon'});
    assert.equal((await repeater.sendCommand({command: 'streamoff'})).result, true);
    assert.equal(repeater._streamViewer, null);
    await repeater.sendCommand({command: 'streamon'});
    repeater._wifi.leaveDevice = async () => false;
    await Object.getPrototypeOf(repeater).stop.call(repeater);
    assert.equal(repeater._streamViewer, null);
    assert.deepEqual(commands, ['taskkill /PID 1234 /T /F', 'taskkill /PID 1235 /T /F']);
});

test('a timed-out streamoff leaves the viewer running', async t => {
    const {repeater, commands} = await createViewerRepeater(t);
    await repeater.sendCommand({command: 'streamon'});
    repeater.popResponse = async () => false;
    assert.equal((await repeater.sendCommand({command: 'streamoff'})).result, false);
    assert.ok(repeater._streamViewer);
    assert.deepEqual(commands, []);
});

test('an exited viewer is not targeted while its streams finish closing', async t => {
    const {repeater, children, commands} = await createViewerRepeater(t);
    await repeater.sendCommand({command: 'streamon'});
    children[0].process.exitCode = 0;
    const stopping = repeater.stopStreamViewer();
    children[0].process.emit('close', 0, null);
    await stopping;
    assert.deepEqual(commands, []);
    assert.equal(repeater._streamViewer, null);
});

test('missing ffplay, spawn errors and stop errors fail the command explicitly', async t => {
    for (const options of [
        {missing: true},
        {spawnError: new Error('spawn failed')},
        {stopError: new Error('stop failed')}
    ]) {
        await t.test(JSON.stringify(options), async t => {
            const {repeater, logs} = await createViewerRepeater(t, options);
            let response = await repeater.sendCommand({command: 'streamon'});
            if (options.stopError) {
                response = await repeater.sendCommand({command: 'streamoff'});
            }
            assert.equal(response.result, false);
            assert.match(response.message, /^Stream Viewer failed:/);
            assert.ok(logs.some(line => line.includes('device command send error:')));
        });
    }
});

// Fake jtDevBLEHost: records calls and answers like the Bluetooth host.
function createBle() {
    const ble = new EventEmitter();
    ble.calls = [];
    ble.connectedName = null;
    ble.running = false;
    ble.scan = async seconds => { ble.calls.push(['scan', seconds]); return {names: ['BBC micro:bit [pogot]']}; };
    ble.connect = async name => {
        ble.calls.push(['connect', name]);
        ble.running = true;
        ble.connectedName = name;
        return {name, characteristics: {}, subscribed: ['buttonAState']};
    };
    ble.disconnect = async () => {
        ble.calls.push(['disconnect']);
        const name = ble.connectedName;
        ble.connectedName = null;
        return {disconnected: Boolean(name), name};
    };
    ble.read = async characteristic => {
        ble.calls.push(['read', characteristic]);
        if (characteristic === 'missing') throw new Error('Characteristic not ready: missing');
        return {hex: '5201'};
    };
    ble.write = async (characteristic, hex) => { ble.calls.push(['write', characteristic, hex]); return {written: 1}; };
    return ble;
}

test('micro:bit requests bypass the sequencer and keep colons in the advertisement name', async t => {
    const ble = createBle();
    const {repeater, connect} = await createRepeater(t, {}, {ble});
    const client = await connect();
    const message = once(client, 'message');
    client.send('7:microbit:sync:connect BBC micro:bit [pogot]');
    const response = JSON.parse((await message)[0]);
    assert.equal(response.commID, 7);
    assert.equal(response.result, true);
    assert.equal(JSON.parse(response.message).name, 'BBC micro:bit [pogot]');
    assert.deepEqual(ble.calls, [['connect', 'BBC micro:bit [pogot]']]);
    assert.equal(repeater.requestQue.length, 0);
});

test('micro:bit read, write, status and scan relay hex and JSON', async t => {
    const ble = createBle();
    const {repeater} = await createRepeater(t, {}, {ble});
    const run = async command => {
        const response = await repeater.execMicrobitCommand({command});
        return [response.result, response.message];
    };
    assert.deepEqual(await run('scan 3'), [true, '["BBC micro:bit [pogot]"]']);
    await run('connect BBC micro:bit [pogot]');
    assert.deepEqual(await run('read magnetometerBearing'), [true, '5201']);
    assert.deepEqual(await run('write ledText 4849'), [true, 'OK']);
    assert.deepEqual(await run('read missing'), [false, 'Characteristic not ready: missing']);
    assert.deepEqual(await run('unknown'), [false, 'not understand']);
    assert.deepEqual(JSON.parse((await run('status'))[1]),
        {connected: true, name: 'BBC micro:bit [pogot]', host: true});
    assert.deepEqual(ble.calls.find(call => call[0] === 'write'), ['write', 'ledText', '4849']);
    assert.deepEqual(ble.calls[0], ['scan', 3]);
});

test('a failed micro:bit command is logged once until the connection changes', async t => {
    const ble = createBle();
    const {repeater, logs} = await createRepeater(t, {}, {ble});
    const run = async command => (await repeater.execMicrobitCommand({command})).message;
    const failures = () => logs.filter(line => line.startsWith('micro:bit command failed:'));
    await run('connect BBC micro:bit [gepit]');
    for (let i = 0; i < 3; i++) {
        assert.equal(await run('read missing'), 'Characteristic not ready: missing');
    }
    assert.equal(failures().length, 1);
    ble.read = async () => { throw new Error('micro:bit is not connected.'); };
    await run('read missing');
    await run('read missing');
    assert.equal(failures().length, 2, 'a different failure is logged once too');
    ble.emit('disconnected', {name: 'x', reason: 'micro:bit disconnected.'});
    await run('read missing');
    assert.equal(failures().length, 3, 'logged again after the connection changes');
    await run('connect BBC micro:bit [gepit]');
    await run('read missing');
    assert.equal(failures().length, 4);
});

test('micro:bit notifications are cached until the device disconnects', async t => {
    const ble = createBle();
    const {repeater} = await createRepeater(t, {}, {ble});
    const notified = async () => (await repeater.execMicrobitCommand({command: 'notified buttonAState'})).message;
    assert.equal(await notified(), '');
    ble.emit('notification', {name: 'x', characteristic: 'buttonAState', hex: '01'});
    ble.emit('notification', {name: 'x', characteristic: 'buttonAState', hex: '02'});
    assert.equal(await notified(), '02');
    assert.equal((await repeater.execMicrobitCommand({command: 'forget buttonAState'})).message, 'OK');
    assert.equal(await notified(), '');
    ble.emit('notification', {name: 'x', characteristic: 'buttonAState', hex: '02'});
    assert.equal(await notified(), '02');
    ble.emit('disconnected', {name: 'x', reason: 'micro:bit disconnected.'});
    assert.equal(await notified(), '');
});

test('micro:bit events are queued in order and handed over once', async t => {
    const ble = createBle();
    const {repeater} = await createRepeater(t, {}, {ble});
    const notified = async () => (await repeater.execMicrobitCommand({command: 'notified microbitEvent'})).message;
    assert.equal(await notified(), '');
    ble.emit('notification', {name: 'x', characteristic: 'microbitEvent', hex: '28230500'});
    ble.emit('notification', {name: 'x', characteristic: 'microbitEvent', hex: '2923070028230600'});
    assert.equal(await notified(), '282305002923070028230600');
    assert.equal(await notified(), '');
    for (let index = 0; index < 70; index++) {
        ble.emit('notification', {name: 'x', characteristic: 'microbitEvent', hex: index.toString(16).padStart(8, '0')});
    }
    const queued = await notified();
    assert.equal(queued.length, 64 * 8, 'only the latest 64 events are kept');
    assert.equal(queued.slice(-8), (69).toString(16).padStart(8, '0'));
});

// Answer each UART line written by s3h as the micro:bit (UART) program would, in pieces of up to 20 bytes.
function answerUart(ble, answer) {
    let written = '';
    ble.write = async (characteristic, hex) => {
        ble.calls.push(['write', characteristic, hex]);
        written += Buffer.from(hex, 'hex').toString('latin1');
        let end;
        while ((end = written.indexOf('\n')) >= 0) {
            const line = written.slice(0, end);
            written = written.slice(end + 1);
            const space = line.indexOf(' ');
            const reply = `${line.slice(0, space)} ${answer(line.slice(space + 1))}\n`;
            setImmediate(() => {
                for (let offset = 0; offset < reply.length; offset += 20) {
                    ble.emit('notification', {name: 'x', characteristic: 'uartTx',
                        hex: Buffer.from(reply.slice(offset, offset + 20), 'latin1').toString('hex')});
                }
            });
        }
        return {written: hex.length / 2};
    };
}

test('UART commands are written in 20-byte pieces and answered by ID', async t => {
    const ble = createBle();
    answerUart(ble, body => (body === 'oops' ? '?unknown command' : `got ${body}`));
    const {repeater} = await createRepeater(t, {}, {ble});
    const run = async command => {
        const response = await repeater.execMicrobitCommand({command});
        return [response.result, response.message];
    };
    const long = 't Hello, micro:bit from Scratch';
    const [first, second] = await Promise.all([run(`uart ${long}`), run('uartread ac x')]);
    assert.deepEqual(first, [true, `got ${long}`]);
    assert.deepEqual(second, [true, 'got ac x']);
    const writes = ble.calls.filter(call => call[0] === 'write');
    assert.ok(writes.every(call => call[1] === 'uartRx' && call[2].length <= 40));
    const text = writes.map(call => Buffer.from(call[2], 'hex').toString('latin1')).join('');
    assert.equal(text, `1 ${long}\n2 ac x\n`, 'lines are written whole, one after another');
    assert.deepEqual(await run('uart oops'), [false, 'unknown command']);
    assert.deepEqual(await run('uart two\nlines'), [false, 'A UART command must be one line.']);
    // ID 4 is next: "4 " + 58 bytes + newline is 61 bytes, one more is refused without writing
    const fits = `t ${'x'.repeat(56)}`;
    assert.deepEqual(await run(`uart ${fits}`), [true, `got ${fits}`]);
    const count = ble.calls.filter(call => call[0] === 'write').length;
    assert.deepEqual(await run(`uart ${fits}y`),
        [false, `A UART command must fit in 61 bytes with its number: ${fits}y`]);
    assert.equal(ble.calls.filter(call => call[0] === 'write').length, count, 'a long line is not written');
    assert.deepEqual(await run('uart hi'), [true, 'got hi'], 'the refused line takes no number');
});

test('UART events are queued and handed over once; a disconnect fails waiting commands', async t => {
    const ble = createBle();
    const {repeater} = await createRepeater(t, {}, {ble});
    const events = async () => JSON.parse((await repeater.execMicrobitCommand({command: 'uartevents'})).message);
    const hex = text => Buffer.from(text, 'latin1').toString('hex');
    ble.emit('notification', {name: 'x', characteristic: 'uartTx', hex: hex('!b A\n!g sh')});
    ble.emit('notification', {name: 'x', characteristic: 'uartTx', hex: hex('ake\n')});
    assert.deepEqual(await events(), ['b A', 'g shake']);
    assert.deepEqual(await events(), []);

    const pending = repeater.execMicrobitCommand({command: 'uart t long text'});
    await new Promise(resolve => setImmediate(resolve));
    ble.emit('disconnected', {name: 'x', reason: 'micro:bit disconnected.'});
    const response = await pending;
    assert.equal(response.result, false);
    assert.equal(response.message, 'micro:bit disconnected.');
    assert.equal(repeater.isQuietRequest({target: 'microbit', command: 'uartread ac x'}), true);
    assert.equal(repeater.isQuietRequest({target: 'microbit', command: 'uartevents'}), true);
    assert.equal(repeater.isQuietRequest({target: 'microbit', command: 'uart t Hi'}), false);
    // Mesh messages are sent on every change and are not logged; starting and joining are
    assert.equal(repeater.isQuietRequest({target: 'mesh', command: 'sensor-update "a" "1"'}), true);
    assert.equal(repeater.isQuietRequest({target: 'mesh', command: 'broadcast "go"'}), true);
    for(const command of ['start', 'connect 192.0.2.1', 'terminate']){
        assert.equal(repeater.isQuietRequest({target: 'mesh', command}), false);
    }
});

test('a micro:bit that stops sending over UART is checked with its version and reconnected', async t => {
    const ble = createBle();
    const unanswered = new Set(['ac x', 'hi']);
    answerUart(ble, body => `got ${body}`);
    const write = ble.write;
    ble.write = async (characteristic, hex) => {
        // A line that the stopped micro:bit takes but does not answer.
        const body = Buffer.from(hex, 'hex').toString('latin1').replace(/^\d+ |\n$/g, '');
        if (unanswered.has(body)) { ble.calls.push(['write', characteristic, hex]); return {written: hex.length / 2}; }
        return write(characteristic, hex);
    };
    const {repeater, logs} = await createRepeater(t, {}, {ble});
    repeater._uartTimeouts = {reply: 2000, stall: 30, probe: 30};
    await ble.connect('BBC micro:bit [pogot]');
    ble.calls.length = 0;

    const response = await repeater.execMicrobitCommand({command: 'uartread ac x'});
    assert.deepEqual([response.result, response.message],
        [false, 'micro:bit (UART) stopped sending and was reconnected.']);
    await waitFor(() => ble.calls.some(call => call[0] === 'connect'));
    const lines = ble.calls.filter(call => call[0] === 'write')
        .map(call => Buffer.from(call[2], 'hex').toString('latin1'));
    assert.deepEqual(lines, ['1 ac x\n', '2 hi\n'], 'the version is asked once before reconnecting');
    assert.deepEqual(ble.calls.filter(call => call[0] !== 'write'),
        [['disconnect'], ['connect', 'BBC micro:bit [pogot]']]);
    assert.ok(logs.some(line => line.includes('micro:bit (UART) stopped sending; reconnecting')));
    assert.equal(ble.connectedName, 'BBC micro:bit [pogot]');
});

test('the client sees no disconnect while a micro:bit that stopped sending is reconnected', async t => {
    const ble = createBle();
    answerUart(ble, body => `got ${body}`);
    const write = ble.write;
    let stopped = true;
    ble.write = async (characteristic, hex) => {
        if (stopped) { ble.calls.push(['write', characteristic, hex]); return {written: hex.length / 2}; }
        return write(characteristic, hex);
    };
    const {repeater} = await createRepeater(t, {}, {ble});
    repeater._uartTimeouts = {reply: 2000, stall: 30, probe: 30};
    await ble.connect('BBC micro:bit [pogot]');
    // The reconnection waits until the test lets it finish.
    let connected;
    const connect = ble.connect;
    ble.connect = async name => {
        await new Promise(resolve => { connected = resolve; });
        return connect(name);
    };
    const status = async () => JSON.parse((await repeater.execMicrobitCommand({command: 'status'})).message);

    const stalled = repeater.execMicrobitCommand({command: 'uartread ac x'});
    await waitFor(() => repeater._uartReconnecting);
    stopped = false;
    assert.deepEqual((await stalled).message, 'micro:bit (UART) stopped sending and was reconnected.');
    await waitFor(() => connected);
    assert.deepEqual(await status(), {connected: true, name: 'BBC micro:bit [pogot]', host: true},
        'connected while reconnecting');
    const waiting = repeater.execMicrobitCommand({command: 'uartread ac y'});
    connected();
    const response = await waiting;
    assert.deepEqual([response.result, response.message], [true, 'got ac y'], 'a command waits for the reconnection');
    assert.equal(repeater._uartReconnecting, null);
});

test('a micro:bit that cannot be reconnected after it stopped sending is disconnected', async t => {
    const ble = createBle();
    ble.write = async (characteristic, hex) => { ble.calls.push(['write', characteristic, hex]); return {written: 1}; };
    const {repeater, logs} = await createRepeater(t, {}, {ble});
    repeater._uartTimeouts = {reply: 2000, stall: 30, probe: 30};
    await ble.connect('BBC micro:bit [pogot]');
    ble.connect = async () => { throw new Error('micro:bit not found'); };
    await repeater.execMicrobitCommand({command: 'uartread ac x'});
    await waitFor(() => logs.some(line => line.includes('micro:bit (UART) reconnect failed: micro:bit not found')));
    const status = JSON.parse((await repeater.execMicrobitCommand({command: 'status'})).message);
    assert.equal(status.connected, false);
});

test('a long sensor read is not reconnected while the micro:bit answers its version', async t => {
    // A compass read on a micro:bit that is not calibrated waits until the calibration ends,
    // while the version is still answered at once.
    const ble = createBle();
    answerUart(ble, body => `got ${body}`);
    const write = ble.write;
    ble.write = async (characteristic, hex) => {
        if (Buffer.from(hex, 'hex').toString('latin1').endsWith(' hd\n')) {
            ble.calls.push(['write', characteristic, hex]);
            return {written: hex.length / 2};
        }
        return write(characteristic, hex);
    };
    const {repeater} = await createRepeater(t, {}, {ble});
    repeater._uartTimeouts = {reply: 300, stall: 30, probe: 100};
    await ble.connect('BBC micro:bit [pogot]');
    ble.calls.length = 0;

    const response = await repeater.execMicrobitCommand({command: 'uartread hd'});
    assert.deepEqual([response.result, response.message], [false, 'micro:bit (UART) did not reply: hd']);
    const lines = ble.calls.filter(call => call[0] === 'write')
        .map(call => Buffer.from(call[2], 'hex').toString('latin1'));
    assert.equal(lines[0], '1 hd\n');
    assert.equal(lines[1], '2 hi\n', 'the version is asked');
    assert.deepEqual(ble.calls.filter(call => call[0] !== 'write'), [], 'and the micro:bit stays connected');
});

test('a UART command other than a sensor read does not check the micro:bit', async t => {
    const ble = createBle();
    const {repeater} = await createRepeater(t, {}, {ble});
    repeater._uartTimeouts = {reply: 100, stall: 20, probe: 20};
    await ble.connect('BBC micro:bit [pogot]');
    ble.calls.length = 0;
    const response = await repeater.execMicrobitCommand({command: 'uart t long text'});
    assert.deepEqual([response.result, response.message], [false, 'micro:bit (UART) did not reply: t long text']);
    assert.deepEqual(ble.calls.map(call => call[0]), ['write'], 'only the command is written');
});

test('a disconnect during a UART write fails every command at once and drops the waiting lines', async t => {
    const ble = createBle();
    const writes = [];
    let finish;
    ble.write = (characteristic, hex) => {
        writes.push(Buffer.from(hex, 'hex').toString('latin1'));
        return new Promise(resolve => { finish = resolve; });
    };
    const {repeater} = await createRepeater(t, {}, {ble});
    const unhandled = [];
    const onUnhandled = error => unhandled.push(error.message);
    process.on('unhandledRejection', onUnhandled);
    t.after(() => process.removeListener('unhandledRejection', onUnhandled));
    const tick = () => new Promise(resolve => setImmediate(resolve));

    const answers = [];
    const pending = ['uart c', 'uart tm'].map(command => repeater.execMicrobitCommand({command})
        .then(response => answers.push([response.result, response.message])));
    await tick();
    ble.emit('disconnected', {name: 'x', reason: 'micro:bit disconnected.'});
    await tick();
    await tick();
    assert.deepEqual(unhandled, []);
    assert.deepEqual(answers, Array(2).fill([false, 'micro:bit disconnected.']), 'without waiting for the write');
    finish();
    await Promise.all(pending);
    await tick();
    assert.deepEqual(writes, ['1 c\n'], 'the line that was waiting is not sent to the next connection');
});

test('micro:bit polling requests are answered without flooding the log', async t => {
    const ble = createBle();
    const {connect, logs} = await createRepeater(t, {}, {ble});
    const client = await connect();
    await waitFor(() => logs.includes('commServ accept client'));
    const before = logs.length;
    const reply = async text => {
        const message = once(client, 'message');
        client.send(text);
        return JSON.parse((await message)[0]);
    };

    assert.equal((await reply('1:microbit:sync:notified buttonAState')).result, true);
    assert.equal((await reply('2:microbit:sync:status')).result, true);
    assert.equal((await reply('3:microbit:sync:read buttonAState')).result, true);
    assert.equal(logs.length, before, 'polling requests and reads are not logged');
    await reply('4:microbit:sync:write ledText 4869');
    assert.ok(logs.some(line => line.includes('handleCommand: write ledText 4869')));
});

test('the micro:bit is disconnected when the last client closes', async t => {
    const ble = createBle();
    const {connect} = await createRepeater(t, {}, {ble});
    const client = await connect();
    await ble.connect('BBC micro:bit [pogot]');
    client.close();
    await waitFor(() => ble.calls.some(call => call[0] === 'disconnect'));
    assert.equal(ble.connectedName, null);
});

test('micro:bit commands fail clearly without a Bluetooth host', async t => {
    const {repeater} = await createRepeater(t);
    const response = await repeater.execMicrobitCommand({command: 'status'});
    assert.equal(response.result, false);
    assert.match(response.message, /not available/);
});

/**
 * Attach a fake Tello that answers each command with the given replies.
 * - `now` arrives at once; `later` arrives 720 ms later, as a real Tello did after a failed `land`
 */
function attachTello(repeater, behavior) {
    const socket = {responseQue: [], sent: []};
    socket.send = async message => {
        const command = message.toString();
        socket.sent.push(command);
        const {now = [], later = []} = behavior[command] || {};
        socket.responseQue.push(...now);
        if (later.length) setTimeout(() => socket.responseQue.push(...later), 720);
    };
    repeater._device = {ip: '192.168.10.1', port: {udp: 8889}, socket};
    repeater._commServ.connected = true;
    return socket;
}

test('a Tello error is a failure that was replied to', async t => {
    const {repeater} = await createRepeater(t);
    attachTello(repeater, {
        'up 50': {now: ['error Motor stop']},
        'go 999 0 0 50': {now: ['out of range']},
        'fly': {now: ['unknown command: fly']},
        'takeoff': {now: ['ok']},
        'ap a b': {now: ['OK,drone will reboot in 3s']},
        'battery?': {now: ['87\r\n']},
        'sn?': {now: ['error']}
    });
    const run = async command => {
        const {result, replied, message} = await repeater.sendCommand({command});
        return [result, replied, message];
    };
    assert.deepEqual(await run('up 50'), [false, true, 'error Motor stop']);
    assert.deepEqual(await run('go 999 0 0 50'), [false, true, 'out of range']);
    assert.deepEqual(await run('fly'), [false, true, 'unknown command: fly']);
    assert.deepEqual(await run('takeoff'), [true, true, 'ok']);
    assert.deepEqual(await run('ap a b'), [true, true, 'OK,drone will reboot in 3s']);
    assert.deepEqual(await run('battery?'), [true, true, '87\r\n']);
    assert.deepEqual(await run('sn?'), [false, true, 'error']);
    repeater.popResponse = async () => false;
    assert.deepEqual(await run('takeoff'), [false, false, 'recv from device: response timeout']);
});

test('the client learns whether Tello replied, only for Tello commands', async t => {
    const {repeater} = await createRepeater(t);
    attachTello(repeater, {land: {now: ['error']}});
    const reply = await repeater.sendResponse(await repeater.sendCommand({commID: '7', command: 'land'}));
    assert.deepEqual(JSON.parse(reply), {commID: 7, result: false, message: 'error', replied: true});
    const other = await repeater.sendResponse({commID: '8', result: true, message: 'OK'});
    assert.deepEqual(JSON.parse(other), {commID: 8, result: true, message: 'OK'});
});

test('the second reply to a failed command does not reach the next commands', async t => {
    const {repeater} = await createRepeater(t);
    const socket = attachTello(repeater, {
        'land': {now: ['error'], later: ['ok']},
        'takeoff': {now: ['error No valid imu']},
        'battery?': {now: ['87']}
    });
    for (let count = 0; count < 2; count++) {
        assert.equal((await repeater.sendCommand({command: 'land'})).message, 'error');
        assert.equal((await repeater.sendCommand({command: 'takeoff'})).message, 'error No valid imu');
        assert.equal((await repeater.sendCommand({command: 'battery?'})).message, '87');
    }
    assert.deepEqual(socket.responseQue, []);
});

test('replies left over from an emergency stop are discarded', async t => {
    const {repeater} = await createRepeater(t);
    const socket = attachTello(repeater, {
        'emergency': {now: ['ok']},
        'takeoff': {now: ['error']}
    });
    await repeater.sendCommandAsync({command: 'emergency'});
    assert.deepEqual(socket.responseQue, ['ok']);
    assert.equal((await repeater.sendCommand({command: 'takeoff'})).message, 'error');
});

test('replies that cannot belong to the command are skipped', async t => {
    const {repeater} = await createRepeater(t);
    attachTello(repeater, {
        'battery?': {now: ['ok', '87']},
        'land': {now: ['87\r\n', 'ok']},
        'command': {now: ['\u0000\u0001', 'ok']}
    });
    assert.equal((await repeater.sendCommand({command: 'battery?'})).message, '87');
    assert.equal((await repeater.sendCommand({command: 'land'})).message, 'ok');
    assert.equal((await repeater.sendCommand({command: 'command'})).message, 'ok');
    repeater.popResponse = async () => false;
    assert.equal((await repeater.sendCommand({command: 'command'})).replied, false);
});

test('the late replies to stop do not reach the command waiting for a reply', async t => {
    const {repeater} = await createRepeater(t);
    const socket = attachTello(repeater, {
        'cw 360': {later: ['forced stop', 'unknown command: stop', 'ok']},
        'battery?': {later: ['forced stop', '58']}
    });
    assert.equal((await repeater.sendCommand({command: 'cw 360'})).message, 'ok');
    assert.equal((await repeater.sendCommand({command: 'battery?'})).message, '58');
    assert.deepEqual(socket.responseQue, []);
});

test('the wait for a reply depends on the command and ends when the device is disconnected', async t => {
    const {repeater} = await createRepeater(t);
    const socket = attachTello(repeater, {});
    const waits = [];
    const popResponse = repeater.popResponse;
    repeater.popResponse = async (sock, timeout) => { waits.push(timeout); return false; };
    for (const command of ['forward 500', 'land', 'command', 'speed 50', 'battery?']) {
        assert.equal((await repeater.sendCommand({command})).result, false);
    }
    // The wait is the time left until the deadline, so it can be a few milliseconds shorter.
    const expected = [30000, 30000, 10000, 10000, 3000];
    assert.equal(waits.length, expected.length);
    waits.forEach((wait, i) => {
        assert.ok(wait <= expected[i] && wait > expected[i] - 100, `wait ${wait} for ${expected[i]}`);
    });

    repeater.popResponse = popResponse;
    const started = Date.now();
    assert.equal(await repeater.popResponse(socket, 200), false);
    assert.ok(Date.now() - started >= 200 && Date.now() - started < 1000);
    setTimeout(() => { socket.ready = false; }, 50);
    assert.equal((await repeater.sendCommand({command: 'forward 500'})).message, 'device is disconnected');
    assert.ok(Date.now() - started < 2000);
});

test('Tello commands never wait for another one except land', async t => {
    const {repeater, connect} = await createRepeater(t, {}, {runSequencer: true});
    const socket = attachTello(repeater, {});
    socket.ready = true;
    const client = await connect();
    const replies = {};
    client.on('message', message => {
        const {commID, ...reply} = JSON.parse(message);
        replies[commID] = reply;
    });
    const busy = {result: false, replied: false, message: '実行中のため受け付けられません'};
    const ok = {result: true, replied: true, message: 'ok'};

    client.send('1:tello:sync:forward 100');
    await waitFor(() => socket.sent.length === 1);
    client.send('2:tello:sync:takeoff');
    client.send('3:tello:sync:battery?');
    client.send('4:tello:sync:land');
    client.send('5:tello:sync:land');
    client.send('6:tello:sync:up 50');
    await waitFor(() => replies[2] && replies[3] && replies[5] && replies[6]);
    for (const id of [2, 3, 5, 6]) assert.deepEqual(replies[id], busy);
    assert.deepEqual(socket.sent, ['forward 100']);

    // land waits for the motion.
    socket.responseQue.push('ok');
    await waitFor(() => socket.sent.length === 2);
    assert.deepEqual(replies[1], ok);
    socket.responseQue.push('ok');
    await waitFor(() => replies[4]);
    assert.deepEqual(replies[4], ok);
    assert.deepEqual(socket.sent, ['forward 100', 'land']);

    // A command sent as soon as the last one finished is accepted.
    const next = new Promise(resolve => {
        client.on('message', message => {
            if (JSON.parse(message).commID === 7) {
                client.send('8:tello:sync:down 50');
                resolve();
            }
        });
    });
    client.send('7:tello:sync:up 50');
    await waitFor(() => socket.sent.length === 3);
    socket.responseQue.push('ok');
    await next;
    await waitFor(() => socket.sent.length === 4);
    socket.responseQue.push('ok');
    await waitFor(() => replies[8]);

    // A motion waits for a query, but only one does.
    client.send('9:tello:sync:battery?');
    await waitFor(() => socket.sent.length === 5);
    client.send('10:tello:sync:up 50');
    client.send('11:tello:sync:down 50');
    await waitFor(() => replies[11]);
    assert.deepEqual(replies[11], busy);
    socket.responseQue.push('87');
    await waitFor(() => socket.sent.length === 6);
    assert.equal(socket.sent.at(-1), 'up 50');
    socket.responseQue.push('ok');
    await waitFor(() => replies[10]);
    assert.deepEqual(replies[10], ok);
});

test('variables, Tello states and an emergency stop do not wait for a Tello command', async t => {
    const {repeater, connect} = await createRepeater(t, {}, {runSequencer: true});
    const socket = attachTello(repeater, {});
    repeater._device.status = {status: {h: 80}, ready: true};
    const written = [];
    repeater._mesh.connected = true;
    repeater._mesh.sock = {write: buffer => { written.push(buffer.toString('utf8', 4)); return true; }};
    const client = await connect();
    const replies = {};
    client.on('message', message => { replies[JSON.parse(message).commID] = JSON.parse(message); });
    client.send('1:tello:sync:forward 100');
    await waitFor(() => socket.sent.length === 1);
    for (let id = 2; id < 12; id++) client.send(`${id}:mesh:sync:sensor-update "x" "${id}"`);
    client.send('12:tello:status:h');
    client.send('13:tello:async:emergency');
    await waitFor(() => replies[11] && replies[12] && replies[13]);
    assert.deepEqual(written, Array.from({length: 10}, (_, i) => `sensor-update "x" "${i + 2}"`));
    assert.equal(replies[12].message, 80);
    assert.deepEqual(socket.sent, ['forward 100', 'emergency']);
    assert.equal(replies[1], undefined);
    socket.responseQue.push('ok');
    await waitFor(() => replies[1]);
});

test('Tello (SDK 1.3) refuses the commands of SDK 2.0 and later without sending them', async t => {
    const {repeater, connect} = await createRepeater(t, {}, {runSequencer: true});
    const tello = {
        'command': {now: ['ok']},
        'sdk?': {now: ['unknown command: sdk?']},
        'cw 90': {now: ['ok']}
    };
    const socket = attachTello(repeater, tello);
    const client = await connect();
    const replies = {};
    client.on('message', message => { replies[JSON.parse(message).commID] = JSON.parse(message); });
    let id = 0;
    const run = async request => {
        id += 1;
        client.send(`${id}:tello:${request}`);
        await waitFor(() => replies[id]);
        return replies[id];
    };
    // Before `command`, which SDK Tello has is not known.
    assert.equal((await run('async:stop')).result, true);
    // `sdk?` after `command` tells it; the reply to `command` stays as it was.
    assert.deepEqual([(await run('sync:command')).message, socket.sent.slice(-2)],
        ['ok', ['command', 'sdk?']]);
    const sent = socket.sent.length;
    const refused = ['async:stop', 'sync:jump 0 0 50 30 0 m1 m2', 'sync:mon', 'sync:moff',
        'sync:mdirection 2', 'sync:ap a b', 'sync:sdk?', 'sync:sn?', 'sync:go 0 0 50 30 m1',
        'sync:curve 20 20 50 40 40 50 30 m-2'];
    // A Tello command fails while another one runs, so send them one by one.
    for (const request of refused) {
        const {result, replied, message} = await run(request);
        assert.deepEqual([result, replied, message],
            [false, false, 'this Tello does not support the command (Tello EDU and RoboMaster TT only)'],
            request);
    }
    assert.equal((await run('sync:cw 90')).result, true);
    assert.deepEqual(socket.sent.slice(sent), ['cw 90']);
    // Tello EDU and RoboMaster TT reply a version number.
    tello['sdk?'] = {now: ['30']};
    await run('sync:command');
    assert.equal((await run('async:stop')).result, true);
    assert.deepEqual(socket.sent.slice(-3), ['command', 'sdk?', 'stop']);
    // Closing the connection forgets it.
    tello['sdk?'] = {now: ['unknown command: sdk?']};
    await run('sync:command');
    await repeater._closeDeviceConnection();
    assert.equal(repeater._device.sdk1, undefined);
});

test('reset discards the replies left over', async t => {
    const {repeater} = await createRepeater(t);
    const socket = attachTello(repeater, {});
    socket.responseQue.push('ok', '87');
    await repeater.execModuleCommand({command: 'reset'});
    assert.deepEqual(socket.responseQue, []);
});

test('only one sequencer runs after a command restarts it', async t => {
    const {repeater, connect} = await createRepeater(t, {}, {runSequencer: true});
    let running = 0;
    let most = 0;
    repeater.handleCommands = async request => {
        if (request.command === 'restart') return repeater.restart();
        running++;
        most = Math.max(most, running);
        await delay(100);
        running--;
        await repeater.sendResponse({...request, result: true, message: 'ok'});
    };
    const client = await connect();
    let replies = 0;
    client.on('message', () => { replies++; });
    for (let count = 0; count < 2; count++) {
        client.send('1:module:sync:restart');
        await delay(900);
    }
    for (let id = 2; id < 6; id++) client.send(`${id}:module:sync:work`);
    await waitFor(() => replies === 4);
    assert.equal(most, 1);
});

test('Tello commands without a connection fail and do not stop the sequencer', async t => {
    const {repeater, connect} = await createRepeater(t, {}, {runSequencer: true});
    repeater._device = {name: 'TEST', ip: '', port: {udp: 8889}};
    const client = await connect();
    const replies = [];
    client.on('message', message => replies.push(JSON.parse(message)));
    client.send('1:tello:status:h');
    client.send('2:tello:sync:battery?');
    client.send('3:tello:async:emergency');
    await waitFor(() => replies.length === 3);
    replies.sort((a, b) => a.commID - b.commID);
    const message = 'device is not connected';
    assert.deepEqual(replies, [
        {commID: 1, result: false, message},
        {commID: 2, result: false, message, replied: false},
        {commID: 3, result: false, message}
    ]);
});
