const assert = require('node:assert/strict');
const {EventEmitter, once} = require('node:events');
const Module = require('node:module');
const test = require('node:test');
const WebSocket = require('ws');

const repeaterPath = require.resolve('../src/jtWebSockRepeater');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(predicate) {
    for (let count = 0; count < 200; count++) {
        if (predicate()) return;
        await delay(10);
    }
    throw new Error('Timed out waiting for the repeater');
}

async function createRepeater(t, overrides = {}) {
    const meshSocket = new EventEmitter();
    const originalLoad = Module._load;
    const mocks = {
        './jtWiFi': class {},
        './jtDevice/jtSleep': {
            wait: async (timeout, interval, predicate) => {
                for (let elapsed = 0; elapsed < timeout; elapsed += interval) {
                    if (await predicate()) return true;
                    await delay(interval);
                }
                return false;
            }
        },
        './jtShell': {jtShell: {}},
        './jtDebugConsole': {logger: {}},
        './jtMesh': {meshServer: {}},
        './jtNetUtil': class {},
        net: {createConnection: () => meshSocket}
    };
    class LocalServer extends WebSocket.Server {
        constructor(options) {
            super({...options, host: '127.0.0.1'});
        }
    }
    const localWebSocket = Object.create(WebSocket);
    localWebSocket.Server = LocalServer;
    mocks.ws = localWebSocket;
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

    const repeater = new Repeater({app: {getAppPath: () => '.'}});
    const logs = [];
    repeater._portComm = 0;
    repeater.log = (...args) => logs.push(args.join(' '));
    repeater.start = () => {};
    let stopped = false;
    repeater.stop = async () => { stopped = true; };
    assert.equal(await repeater.init(), true);
    const server = repeater._commServ;
    const clients = [];
    let closed = false;
    server.on('close', () => { closed = true; });
    t.after(async () => {
        for (const client of clients) client.terminate();
        if (!closed) {
            const serverClosed = once(server, 'close');
            server.close();
            await serverClosed;
        }
    });

    async function connect() {
        const client = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
        clients.push(client);
        await once(client, 'open');
        return client;
    }
    return {repeater, server, logs, meshSocket, connect, isStopped: () => stopped};
}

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
