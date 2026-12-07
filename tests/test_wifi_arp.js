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

function setup(t, {output = arpOutput, arpError = null, pingResult = {alive: true}} = {}) {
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
    let elapsed = 0;
    t.mock.method(Date, 'now', () => elapsed);
    class NetUtil {
        constructor() {
            this.event = new EventEmitter();
            this.stopped = false;
        }
        async ping(ip) {
            pingCalls.push(ip);
            elapsed += 1000;
            return typeof pingResult === 'function' ? pingResult(elapsed) : pingResult;
        }
        startWatchdog() {}
        stopWatchdog() { this.stopped = true; }
    }
    const mocks = {
        './jtShell': {isWin32: () => true},
        './jtDevice/jtSleep': async ms => { elapsed += ms; },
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
    wifi._connectByNetsh = async () => ({success: true, msg: 'connected'});
    wifi._queryIfaceState = async () => ({
        success: true, msg: 'success', ssid: 'Tello', connection: 'connected', power: true
    });
    t.after(() => {
        wifi.stop();
        childProcess.exec = originalExec;
        Object.defineProperty(process, 'platform', originalPlatform);
        delete require.cache[wifiPath];
    });
    return {wifi, logs, pingCalls, getArpCalls: () => arpCalls, elapsed: () => elapsed};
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
            assert.equal(result.msg, alive ? 'connect successfully but arp lookup failed' : 'host confirmation timed out after 45 seconds');
            assert.ok(pingCalls.length >= 1);
            assert.ok(pingCalls.every(ip => ip === '192.168.10.1'));
        });
    }
});

test('one connection waits for delayed host readiness and leaves scan results unchanged', async t => {
    for (const readyAfter of [17000, 39000]) {
        await t.test(`host ready after ${readyAfter} ms`, async t => {
            const {wifi, elapsed} = setup(t, {output: '', pingResult: ms => ({alive: ms >= readyAfter})});
            const network = {ssid: 'Tello', mac: '60:60:1f:d2:d5:55', ip: null, host: null};
            const result = await wifi.connect(network, '192.168.10.1');
            assert.equal(result.success, true);
            assert.ok(elapsed() >= readyAfter);
            assert.ok(elapsed() < 45000);
            assert.equal(network.ip, null);
            assert.equal(network.host, null);
        });
    }
});

test('cached ARP entries cannot make an unreachable host connect successfully', async t => {
    const {wifi, elapsed} = setup(t, {pingResult: {alive: false}});
    const result = await wifi.connect({ssid: 'Tello', mac: '60:60:1f:d2:d5:55'}, '192.168.10.1');
    assert.equal(result.success, false);
    assert.ok(elapsed() >= 45000);
    assert.ok(elapsed() <= 46000);
    assert.equal(wifi.connectionState.network.ip, null);
    assert.equal(wifi.connectionState.network.host, null);
    assert.equal(wifi._watchdog, null);
});

test('SSID changes discard the old host and emit disconnection before connection', async t => {
    const {wifi} = setup(t);
    await wifi.connect({ssid: 'Tello', mac: '60:60:1f:d2:d5:55'}, '192.168.10.1');
    const host = wifi.connectionState.network.host;
    const events = [];
    wifi.event.on('disconnected', () => events.push('disconnected'));
    wifi.event.on('connected', () => events.push('connected'));
    wifi._queryIfaceState = async () => ({
        success: true, msg: 'success', ssid: 'Internet', connection: 'connected', power: true
    });
    await wifi.refreshIfaceState();
    assert.equal(wifi.connectionState.network.ssid, 'Internet');
    assert.equal(wifi.connectionState.network.ip, null);
    assert.equal(wifi.connectionState.network.host, null);
    assert.equal(host.stopped, true);
    assert.deepEqual(events, ['disconnected', 'connected']);
    assert.equal(wifi._watchdog, null);
});

test('reinitializing after switching SSIDs preserves the original infrastructure AP', async t => {
    const {wifi} = setup(t);
    wifi.scan = async () => 1;
    wifi.lookup = async ssid => ({ssid, mac: '60:60:1f:d2:d5:55'});
    wifi.getPassword = async network => network;
    await wifi.init();
    wifi._queryIfaceState = async () => ({
        success: true, msg: 'success', ssid: 'Other', connection: 'connected', power: true
    });
    await wifi.init();
    assert.equal(wifi._infraAP.ssid, 'Tello');
});

test('starting on the device SSID does not save it as an infrastructure AP', async t => {
    const {wifi} = setup(t);
    wifi.scan = async () => 1;
    wifi.getPassword = async network => network;
    await wifi.init(false, 'Tello');
    assert.equal(wifi._infraAP, null);
});

test('concurrent state refreshes wait for the same query before returning', async t => {
    const {wifi} = setup(t);
    let reply;
    wifi._queryIfaceState = () => new Promise(resolve => { reply = resolve; });
    const first = wifi.refreshIfaceState();
    const second = wifi.refreshIfaceState();
    reply({success: true, msg: 'success', ssid: 'Internet', connection: 'connected', power: true});
    assert.deepEqual(await Promise.all([first, second]), [true, true]);
    assert.equal(wifi.connectionState.network.ssid, 'Internet');
});

test('a different SSID during host readiness fails without installing a watchdog', async t => {
    const {wifi, elapsed} = setup(t, {output: '', pingResult: {alive: false}});
    wifi._queryIfaceState = async () => ({
        success: true, msg: 'success', ssid: elapsed() < 2000 ? 'Tello' : 'Internet',
        connection: 'connected', power: true
    });
    const result = await wifi.connect({ssid: 'Tello', mac: '60:60:1f:d2:d5:55'}, '192.168.10.1');
    assert.equal(result.success, false);
    assert.equal(result.msg, 'target Wi-Fi disconnected during host confirmation');
    assert.ok(elapsed() < 45000);
    assert.equal(wifi._watchdog, null);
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
