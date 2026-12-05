const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const {EventEmitter} = require('node:events');
const Module = require('node:module');
const test = require('node:test');

const wifiPath = require.resolve('../src/jtWiFi');
const arpOutput = [
    'インターフェイス: 192.168.10.2 --- 0x6',
    '  インターネット アドレス  物理アドレス       種類',
    '  192.168.10.1             60-60-1f-d2-d5-55  動的',
    '  192.168.20.1             60-60-1f-d2-d5-55  動的'
].join('\r\n');

function setup(t, {output = arpOutput, arpError = null, pingResult = false} = {}) {
    const originalExec = childProcess.exec;
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    let arpCalls = 0;
    childProcess.exec = (command, callback) => {
        assert.equal(command, 'arp -a');
        arpCalls++;
        callback(arpError, output);
    };
    Object.defineProperty(process, 'platform', {value: 'win32'});

    const logs = [];
    const pingCalls = [];
    class NetUtil {
        constructor() {
            this.event = new EventEmitter();
        }
        async ping(ip) {
            pingCalls.push(ip);
            return pingResult;
        }
        startWatchdog() {}
        stopWatchdog() {}
    }
    const mocks = {
        'wifi-control': {},
        './jtShell': {},
        './jtDevice/jtSleep': {},
        './jtNetUtil': NetUtil,
        './jtDebugConsole': {logger: {log: (...args) => logs.push(args)}}
    };
    const originalLoad = Module._load;
    Module._load = function(request, parent, ...args) {
        if (parent && parent.filename === wifiPath && Object.hasOwn(mocks, request)) {
            return mocks[request];
        }
        return originalLoad.call(this, request, parent, ...args);
    };
    delete require.cache[wifiPath];
    let WiFi;
    try {
        WiFi = require(wifiPath);
    } finally {
        Module._load = originalLoad;
    }
    const wifi = new WiFi();
    wifi.connectToAP_Promise = async () => ({success: true, msg: 'connected'});
    wifi.refreshIfaceState = () => {};
    t.after(() => {
        wifi.stop();
        childProcess.exec = originalExec;
        Object.defineProperty(process, 'platform', originalPlatform);
        delete require.cache[wifiPath];
    });
    return {wifi, logs, pingCalls, getArpCalls: () => arpCalls};
}

test('Japanese ARP output resolves the last matching MAC with one lookup', async t => {
    const {wifi, getArpCalls} = setup(t);
    const result = await wifi.connect({ssid: 'Tello', mac: '60-60-1F-D2-D5-55'}, '192.168.10.1');
    assert.equal(result.success, true);
    assert.equal(wifi.connectionState.network.ip, '192.168.20.1');
    assert.equal(getArpCalls(), 1);
});

test('ARP miss uses target only when ping reports it alive', async t => {
    for (const [alive, expected] of [[true, true], [false, false]]) {
        await t.test(`ping alive: ${alive}`, async t => {
            const {wifi, pingCalls} = setup(t, {output: '', pingResult: {alive}});
            const result = await wifi.connect({ssid: 'Tello', mac: '60:60:1f:d2:d5:55'}, '192.168.10.1');
            assert.equal(result.success, expected);
            assert.equal(wifi.connectionState.network.ip, alive ? '192.168.10.1' : null);
            assert.equal(result.msg, alive ? 'connect successfully but arp lookup failed' : 'connected but host not found');
            assert.deepEqual(pingCalls, ['192.168.10.1']);
        });
    }
});

test('ARP command errors and invalid MACs report failure', async t => {
    for (const [name, options, mac] of [
        ['command error', {arpError: new Error('arp failed')}, '60:60:1f:d2:d5:55'],
        ['invalid MAC', {}, null]
    ]) {
        await t.test(name, async t => {
            const {wifi, logs} = setup(t, options);
            const result = await wifi.connect({ssid: 'Tello', mac}, '192.168.10.1');
            assert.equal(result.success, false);
            assert.equal(result.msg, 'WiFi connection or host lookup failed');
            assert.ok(logs.some(args => args[0] === 'connect error:'));
        });
    }
});
