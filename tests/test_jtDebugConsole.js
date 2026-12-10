const assert = require('node:assert/strict');
const net = require('node:net');
const test = require('node:test');

test('logging only writes to the console and shows errors', t => {
    const listen = t.mock.method(net.Server.prototype, 'listen', () => {});
    const lines = [];
    t.mock.method(console, 'log', (...args) => lines.push(args));
    const {logger} = require('../src/jtDebugConsole');
    const circular = {name: 'x'};
    circular.self = circular;

    logger.log('100%d %s', 'a', 1, null, undefined, {key: 'value'}, Buffer.from([1, 255]));
    logger.log(new Error('reason'));
    logger.log('circular:', circular);

    assert.equal(listen.mock.callCount(), 0);
    assert.deepEqual(lines[0], ["100%d %s a 1 null undefined { key: 'value' } <Buffer 01 ff>"]);
    assert.match(lines[1][0], /^Error: reason/);
    assert.match(lines[2][0], /^circular: .*Circular/);
});
