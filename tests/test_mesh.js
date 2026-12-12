const assert = require('node:assert/strict');
const {once} = require('node:events');
const net = require('node:net');
const test = require('node:test');

const {jtMeshServer, readMeshPackets, parseMeshMessage} = require('../src/jtMesh');

// Build a packet of Remote Sensors Protocol.
function packet(message) {
    const body = Buffer.from(message);
    const result = Buffer.alloc(4 + body.length);
    result.writeUInt32BE(body.length);
    body.copy(result, 4);
    return result;
}

test('packets split or joined by TCP are read whole', () => {
    const joined = Buffer.concat([packet('broadcast "a"'), packet('sensor-update "温度" "23"')]);
    // split in the middle of the second packet, and of its length
    for (const at of [joined.length - 3, packet('broadcast "a"').length + 2]) {
        const first = readMeshPackets(joined.subarray(0, at));
        assert.deepEqual(first.messages, ['broadcast "a"']);
        const second = readMeshPackets(Buffer.concat([first.rest, joined.subarray(at)]));
        assert.deepEqual(second.messages, ['sensor-update "温度" "23"']);
        assert.equal(second.rest.length, 0);
    }
    assert.deepEqual(readMeshPackets(joined).messages.length, 2);
});

test('a broken length drops the received data instead of waiting forever', () => {
    const broken = Buffer.alloc(8);
    broken.writeUInt32BE(0x7fffffff);
    assert.deepEqual(readMeshPackets(broken), {messages: [], rest: Buffer.alloc(0)});
});

test('quoted values keep spaces, quotes and empty values in their pairs', () => {
    const parsed = parseMeshMessage(1, 'sensor-update "a b" "x ""y""" "empty" "" "n" 23 "last"');
    assert.deepEqual(parsed.map(({key, value}) => [key, value]), [
        ['a b', 'x "y"'], ['empty', ''], ['n', '23'], ['last', null]
    ]);
    assert.deepEqual(parseMeshMessage(1, 'broadcast "go now"').map(({key, value}) => [key, value]),
        [['go now', null]]);
    assert.deepEqual(parseMeshMessage(1, 'no-space'), []);
    assert.deepEqual(parseMeshMessage(1, null), []);
});

test('composed packets hold every message type and parse back the same', () => {
    const server = new jtMeshServer();
    const data = [
        {messageType: 'broadcast', key: 'go "now"', value: null},
        {messageType: 'sensor-update', key: 'a b', value: ''},
        {messageType: 'sensor-update', key: 'n', value: '23'}
    ];
    const {messages, rest} = readMeshPackets(server.composeMeshMessage(data));
    assert.equal(rest.length, 0);
    assert.deepEqual(messages.flatMap(message => parseMeshMessage(1, message))
        .map(({messageType, key, value}) => ({messageType, key, value})), data);
});

test('the Mesh server relays split and joined packets to the other clients', async t => {
    const server = new jtMeshServer();
    await server.start();
    t.after(() => server.stop());
    const connect = async () => {
        const socket = net.createConnection({host: '127.0.0.1', port: 42001});
        await once(socket, 'connect');
        t.after(() => socket.destroy());
        return socket;
    };
    const sender = await connect();
    const receiver = await connect();
    await new Promise(resolve => setTimeout(resolve, 50));
    let received = Buffer.alloc(0);
    receiver.on('data', data => {
        received = Buffer.concat([received, data]);
    });
    const joined = Buffer.concat([packet('sensor-update "a b" "1 2"'), packet('broadcast "go"')]);
    sender.write(joined.subarray(0, 7));
    await new Promise(resolve => setTimeout(resolve, 50));
    sender.write(joined.subarray(7));
    const deadline = Date.now() + 2000;
    while (readMeshPackets(received).messages.length < 2 && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.deepEqual(readMeshPackets(received).messages, ['sensor-update "a b" "1 2"', 'broadcast "go"']);
});
