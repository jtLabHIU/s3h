const assert = require('node:assert/strict');
const test = require('node:test');
const Device = require('../src/jtDevice/jtDevice');
const Server = require('../src/jtDevice/jtDevServ');

test('host and devices use distinct v4 UUIDs and remain discoverable', () => {
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    const host = Device.uuid;
    const first = new Device('first');
    const second = new Device('second');
    const server = new Server();
    assert.match(host, uuidPattern);
    assert.match(first.uuid, uuidPattern);
    assert.match(second.uuid, uuidPattern);
    assert.equal(new Set([host, first.uuid, second.uuid]).size, 3);
    assert.equal(Device.uuid, host);
    assert.equal(server.uuid, host);
    assert.equal(Device.getDeviceByUUID(first.uuid), first);
    assert.equal(Device.getDeviceByUUID(second.uuid), second);
    assert.equal(Device.getDeviceByUUID(host), server);
});
