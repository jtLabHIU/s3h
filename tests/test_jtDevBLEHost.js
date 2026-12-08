'use strict';

const assert = require('node:assert/strict');
const {EventEmitter, once} = require('node:events');
const {PassThrough} = require('node:stream');
const test = require('node:test');

const BLEHost = require('../src/jtDevice/jtDevBLEHost');

const NAME = 'BBC micro:bit [test]';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// Fake utility process: answers requests through a handler chosen by each test.
function createFork(respond = () => ({ok: true, result: {}})) {
    const children = [];
    const fork = (script, args, options) => {
        const child = new EventEmitter();
        child.script = script;
        child.options = options;
        child.posted = [];
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.killed = false;
        child.postMessage = message => {
            child.posted.push(message);
            const reply = respond(message, child);
            if (reply) setImmediate(() => child.emit('message', {id: message.id, ...reply}));
        };
        child.kill = () => {
            child.killed = true;
            setImmediate(() => child.emit('exit', 0));
        };
        children.push(child);
        setImmediate(() => child.emit('message', {event: 'ready', pid: 1000 + children.length}));
        return child;
    };
    return {fork, children};
}

function createHost(t, respond, options = {}) {
    const {fork, children} = createFork(respond);
    const host = new BLEHost({fork, restartDelays: [10], log: () => {}, ...options});
    t.after(() => host.stop());
    return {host, children};
}

test('the host process is started on first request with the WinRT binding on Windows', async t => {
    const {host, children} = createHost(t, () => ({ok: true, result: {hex: '5201'}}));
    assert.equal(children.length, 0);
    assert.deepEqual(await host.read('magnetometerBearing'), {hex: '5201'});
    assert.equal(children.length, 1);
    assert.match(children[0].script, /jtDevBLE\.js$/);
    if (process.platform === 'win32') assert.equal(children[0].options.env.NOBLE_BINDINGS, 'win');
    assert.deepEqual(children[0].posted[0].params, {characteristic: 'magnetometerBearing'});
});

test('host errors are rejected with their message', async t => {
    const {host} = createHost(t, () => ({ok: false, error: 'micro:bit is not connected.'}));
    await assert.rejects(host.read('buttonAState'), /not connected/);
});

test('requests time out when the host does not answer', async t => {
    const {host} = createHost(t, () => null);
    await assert.rejects(host.request('read', {}, 20), /timed out: read/);
});

test('a crash fails pending requests, reports the disconnect and restarts the host', async t => {
    const {host, children} = createHost(t, message => (message.type === 'connect'
        ? {ok: true, result: {name: NAME}} : null));
    await host.connect(NAME);
    assert.equal(host.connectedName, NAME);
    const disconnected = once(host, 'disconnected');
    const exited = once(host, 'exit');
    const pending = host.request('read', {characteristic: 'buttonAState'}, 5000);
    await delay(5);
    children[0].emit('exit', 3221225477);
    await assert.rejects(pending, /exited \(code 3221225477\)/);
    assert.deepEqual((await disconnected)[0], {name: NAME, reason: 'Bluetooth host exited (code 3221225477).'});
    assert.deepEqual((await exited)[0], {code: 3221225477, expected: false});
    assert.equal(host.connectedName, null);
    for (let count = 0; count < 100 && children.length < 2; count++) await delay(5);
    assert.equal(children.length, 2);
    assert.equal(host.generation, 2);
});

test('disconnect events from the host clear the connected name', async t => {
    const {host, children} = createHost(t, message => (message.type === 'connect'
        ? {ok: true, result: {name: NAME}} : null));
    await host.connect(NAME);
    const disconnected = once(host, 'disconnected');
    children[0].emit('message', {event: 'disconnected', name: NAME, reason: 'micro:bit disconnected.'});
    await disconnected;
    assert.equal(host.connectedName, null);
});

test('notifications are emitted to listeners', async t => {
    const {host, children} = createHost(t);
    await host.start();
    const notified = once(host, 'notification');
    children[0].emit('message', {event: 'notification', name: NAME, characteristic: 'buttonAState', hex: '01'});
    assert.equal((await notified)[0].hex, '01');
});

test('stop disconnects, kills the host and does not restart it', async t => {
    const {host, children} = createHost(t, message => (message.type === 'connect'
        ? {ok: true, result: {name: NAME}} : {ok: true, result: {disconnected: true, name: NAME}}));
    await host.connect(NAME);
    await host.stop();
    assert.equal(children[0].posted.at(-1).type, 'disconnect');
    assert.equal(children[0].killed, true);
    await delay(30);
    assert.equal(children.length, 1);
    await assert.rejects(host.read('buttonAState'), /stopped/);
});

test('disconnect without a running host does not start one', async t => {
    const {host, children} = createHost(t);
    assert.deepEqual(await host.disconnect(), {disconnected: false, name: null});
    assert.equal(children.length, 0);
});

test('host output is piped and logged line by line with a prefix', async t => {
    const logs = [];
    const {host, children} = createHost(t, undefined, {log: (...args) => logs.push(args.join(' '))});
    await host.start();
    assert.equal(children[0].options.stdio, 'pipe');
    children[0].stdout.write('Scanning for BBC micro:bit [test]\r\ntarget fo');
    children[0].stdout.write('und\n');
    children[0].stderr.write('micro:bit error: micro:bit disconnected.\n');
    await delay(10);
    assert.deepEqual(logs.filter(line => line.startsWith('[BLE]')), [
        '[BLE] Scanning for BBC micro:bit [test]',
        '[BLE] target found',
        '[BLE] micro:bit error: micro:bit disconnected.'
    ]);
});
