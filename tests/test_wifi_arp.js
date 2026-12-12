const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const Module = require('node:module');
const test = require('node:test');

const wifiPath = require.resolve('../src/jtWiFi');
const arpOutput = [
    'インターフェイス: 192.168.10.2 --- 0x6',
    '  インターネット アドレス  物理アドレス       種類',
    '  192.168.10.1             60-60-1f-d2-d5-55  動的',
    '  192.168.20.1             60-60-1f-d2-d5-55  動的'
].join('\r\n');

function setup(t, {output = arpOutput, arpError = null, pingResult = {alive: true}, interfaces = null} = {}) {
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
    const commands = [];
    const programs = [];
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
        './jtShell': {
            isWin32: () => true,
            execPromise: async command => {
                commands.push(command);
                return {error: null, stdout: '', stderr: ''};
            },
            execFilePromise: async (file, args) => {
                programs.push([file, ...args]);
                commands.push('netsh ' + args.join(' '));
                return {error: null, stdout: '', stderr: ''};
            }
        },
        './jtDevice/jtSleep': async ms => { elapsed += ms; },
        './jtNetUtil': NetUtil,
        './jtDebugConsole': {logger: {log: (...args) => logs.push(args)}}
    };
    if (interfaces) {
        mocks.os = {networkInterfaces: () => interfaces(elapsed)};
    }
    const shell = mocks['./jtShell'];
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
    return {wifi, shell, logs, commands, programs, pingCalls, getArpCalls: () => arpCalls, elapsed: () => elapsed};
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

test('the wait for the device is logged on changes and every 5 seconds', async t => {
    const wifi = {internal: false, family: 'IPv4'};
    const {wifi: manager, logs} = setup(t, {
        output: '',
        pingResult: ms => ({alive: ms >= 20000}),
        interfaces: ms => ({
            'Loopback Pseudo-Interface 1': [{internal: true, family: 'IPv4', address: '127.0.0.1'}],
            'Wi-Fi': ms < 12000 ? [] : [{...wifi, address: '192.168.10.2'}]
        })
    });
    const result = await manager.connect({ssid: 'Tello', mac: '60:60:1f:d2:d5:55'}, '192.168.10.1');
    assert.equal(result.success, true);
    const checks = logs.filter(args => args[0].startsWith('jtWiFi:host check'));
    const states = checks.map(args => args[1]);
    const noAddress = 'local IPv4: none, ARP: none, ping 192.168.10.1: no answer';
    const address = 'local IPv4: Wi-Fi 192.168.10.2, ARP: none, ping 192.168.10.1: no answer';
    // the first attempt, the periodic lines, the new address and the answer
    assert.equal(states[0], noAddress);
    assert.ok(states.includes(address));
    assert.equal(states.at(-1), 'local IPv4: Wi-Fi 192.168.10.2, ARP: none, ping 192.168.10.1: alive');
    assert.ok(checks.length < 12, `logged ${checks.length} of about 17 attempts`);
    assert.ok(checks.every(args => /^\(\+\d+ ms\)$/.test(args[2])));
});

test('a PC without a Wi-Fi adapter reports it and is never disconnected', async t => {
    const output = 'There is no wireless interface on the system.\r\n';
    for (const [name, error, expected] of [
        ['exit code 0', null, 'no Wi-Fi interface found'],
        ['exit code 1', new Error('exit code 1'), output]
    ]) {
        await t.test(name, async t => {
            const {wifi, shell, commands} = setup(t);
            shell.execPromise = async command => {
                commands.push(command);
                return {error, stdout: output, stderr: ''};
            };
            delete wifi._queryIfaceState;
            const state = await wifi._queryIfaceState();
            assert.equal(state.success, false);
            assert.equal(state.msg, expected);
            wifi._deviceSSID = 'Tello';
            assert.equal(await wifi.leaveDevice(), false);
            assert.ok(!commands.some(command => /disconnect/.test(command)));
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

test('switching devices preserves the infrastructure AP', async t => {
    const {wifi, state} = await connectDevice(t, 'Internet');
    assert.equal(state.ssid, 'Tello');
    await wifi.init(false, 'Tello2');
    assert.equal(wifi._infraAP.ssid, 'Internet');
});

test('starting on the device SSID does not save it as an infrastructure AP', async t => {
    const {wifi} = setup(t);
    wifi.scan = async () => 1;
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

// Let netsh commands change a simulated Wi-Fi interface.
function simulateInterface(fixture, ssid) {
    const {wifi, commands} = fixture;
    const state = {ssid, connection: ssid ? 'connected' : 'disconnected'};
    wifi._queryIfaceState = async () => {
        const command = commands.at(-1) || '';
        const connect = command.match(/^netsh wlan connect name=(.*) ssid=/);
        if (command === 'netsh wlan disconnect') {
            Object.assign(state, {ssid: null, connection: 'disconnected'});
        } else if (connect) {
            Object.assign(state, {ssid: connect[1], connection: 'connected'});
        }
        return {success: true, msg: 'success', power: true, ...state};
    };
    wifi._connectByNetsh = async network => {
        Object.assign(state, {ssid: network.ssid, connection: 'connected'});
        return {success: true, msg: 'connected'};
    };
    wifi.scan = async () => 1;
    wifi.lookup = async ssid => ({ssid, mac: '60:60:1f:d2:d5:55'});
    return state;
}
const tello = {ssid: 'Tello', mac: '60:60:1f:d2:d5:55'};
const changes = commands => commands.filter(command => /^netsh wlan (dis)?connect/.test(command));

async function connectDevice(t, ssid) {
    const fixture = setup(t);
    const state = simulateInterface(fixture, ssid);
    t.mock.method(fs, 'existsSync', () => true);
    await fixture.wifi.init(false, tello.ssid);
    assert.equal((await fixture.wifi.connect(tello, '192.168.10.1')).success, true);
    return {...fixture, state};
}

test('a network that s3h did not connect to is never disconnected', async t => {
    for (const ssid of ['Internet', 'Tello']) {
        await t.test(ssid, async t => {
            const fixture = setup(t);
            simulateInterface(fixture, ssid);
            assert.equal(await fixture.wifi.leaveDevice(), false);
            assert.deepEqual(changes(fixture.commands), []);
        });
    }
});

test('leaving a device returns to the network used before it', async t => {
    const {wifi, commands, state} = await connectDevice(t, 'Internet');
    assert.equal(await wifi.leaveDevice(), true);
    assert.deepEqual(changes(commands), [
        'netsh wlan disconnect', 'netsh wlan connect name=Internet ssid=Internet'
    ]);
    assert.equal(state.ssid, 'Internet');

    // The latest network counts when the user has changed it before the next connection.
    Object.assign(state, {ssid: 'Other', connection: 'connected'});
    commands.length = 0;
    await wifi.init(false, tello.ssid);
    assert.equal((await wifi.connect(tello, '192.168.10.1')).success, true);
    assert.equal(await wifi.leaveDevice(), true);
    assert.equal(changes(commands).at(-1), 'netsh wlan connect name=Other ssid=Other');
});

test('leaving a device only disconnects when there was no network before it', async t => {
    const {wifi, commands} = await connectDevice(t, null);
    assert.equal(await wifi.leaveDevice(), true);
    assert.deepEqual(changes(commands), ['netsh wlan disconnect']);
});

test('a network selected by the user after a device is left untouched', async t => {
    const {wifi, commands, state} = await connectDevice(t, 'Internet');
    Object.assign(state, {ssid: 'Other', connection: 'connected'});
    assert.equal(await wifi.leaveDevice(), false);
    assert.deepEqual(changes(commands), []);
});

test('an explicit request leaves a device that the user connected to', async t => {
    const fixture = setup(t);
    simulateInterface(fixture, 'Tello');
    assert.equal(await fixture.wifi.leaveDevice('Tello'), true);
    assert.deepEqual(changes(fixture.commands), ['netsh wlan disconnect']);
});

test('SSIDs never reach a command shell', async t => {
    const ssid = 'x" & calc & "%PATH%';
    const fixture = setup(t);
    const {wifi, programs} = fixture;
    const connectByNetsh = Object.getPrototypeOf(wifi)._connectByNetsh;
    simulateInterface(fixture, ssid);
    const shellCommands = [];
    const execPromise = fixture.shell.execPromise;
    fixture.shell.execPromise = command => {
        shellCommands.push(command);
        return execPromise(command);
    };
    fixture.shell.writeFileSync = () => {};
    fixture.shell.temp = () => 'C:\\Temp';
    t.mock.method(fs, 'existsSync', () => true);
    t.mock.method(fs, 'unlinkSync', () => {});

    // Remember it as the infrastructure AP, return to it, and connect to it as a device.
    await wifi.init(false, 'Tello');
    assert.equal(wifi._infraAP.ssid, ssid);
    await wifi.connectToInfraAP();
    assert.equal((await connectByNetsh.call(wifi, {ssid})).success, true);
    assert.equal(programs.length, 2);
    for (const [file, ...args] of programs) {
        assert.match(file, /System32\\netsh\.exe$/i);
        assert.deepEqual(args, ['wlan', 'connect', `name=${ssid}`, `ssid=${ssid}`]);
    }
    assert.ok(shellCommands.length > 0);
    assert.ok(shellCommands.every(command => !command.includes('calc')));
});

test('only the device connected to last time is recalled', async t => {
    const {wifi, state} = await connectDevice(t, 'Internet');
    assert.deepEqual(await wifi.recallDevice('Tello'), tello);

    // The network used before the device is still remembered without a scan.
    Object.assign(state, {ssid: 'Other', connection: 'connected'});
    await wifi.refreshIfaceState();
    assert.deepEqual(await wifi.recallDevice('Tello'), tello);
    assert.equal(wifi._infraAP.ssid, 'Other');

    // Another device needs a scan, and so does the next connection to this one.
    assert.equal(await wifi.recallDevice('Tello2'), null);
    assert.equal(await wifi.recallDevice('Tello'), null);
});

test('a failed connection forgets the last device', async t => {
    const {wifi, state} = await connectDevice(t, 'Internet');
    Object.assign(state, {ssid: 'Internet', connection: 'connected'});
    wifi._connectByNetsh = async () => ({success: false, msg: 'failed'});
    assert.equal((await wifi.connect(tello, '192.168.10.1')).success, false);
    assert.equal(await wifi.recallDevice('Tello'), null);
});

test('a connection without a scan skips the profile check and gives up early', async t => {
    const fixture = setup(t);
    const {wifi, commands, elapsed} = fixture;
    const connectByNetsh = Object.getPrototypeOf(wifi)._connectByNetsh;
    wifi._queryIfaceState = async () => ({
        success: true, msg: 'success', ssid: 'Internet', connection: 'connected', power: true
    });
    wifi._hasProfile = async () => { commands.push('profiles'); return true; };
    await connectByNetsh.call(wifi, tello);
    const scanned = elapsed();
    assert.equal(commands[0], 'profiles');
    commands.length = 0;
    wifi._lastDevice = tello;
    assert.equal((await connectByNetsh.call(wifi, tello)).success, false);
    assert.ok(elapsed() - scanned < scanned);
    assert.deepEqual(commands, ['netsh wlan connect name=Tello ssid=Tello']);

    // The retry after a scan gives up early as well, but checks the profile.
    wifi._lastDevice = null;
    const direct = elapsed();
    assert.equal((await connectByNetsh.call(wifi, tello, true)).success, false);
    assert.ok(elapsed() - direct < scanned);
    assert.equal(commands[1], 'profiles');
});

test('the network to return to is decided at each connection', async t => {
    const {wifi, commands, state} = await connectDevice(t, 'Internet');
    // Connecting again from the device network keeps it.
    await wifi.refreshIfaceState();
    assert.equal(wifi.forgetUnusedInfraAP(), false);
    assert.equal(wifi._infraAP.ssid, 'Internet');

    // Connecting again without any network forgets it.
    Object.assign(state, {ssid: null, connection: 'disconnected'});
    await wifi.refreshIfaceState();
    assert.equal(wifi.forgetUnusedInfraAP(), true);
    assert.equal((await wifi.connect(tello, '192.168.10.1')).success, true);
    commands.length = 0;
    assert.equal(await wifi.leaveDevice(), true);
    assert.deepEqual(changes(commands), ['netsh wlan disconnect']);
});

test('a disconnection tells whether the device network was lost', async t => {
    const {wifi, state} = await connectDevice(t, 'Internet');
    const lost = [];
    wifi.event.on('disconnected', (fromDevice, ssid) => lost.push([fromDevice, ssid]));
    for (const ssid of ['Internet', null]) {
        Object.assign(state, {ssid, connection: ssid ? 'connected' : 'disconnected'});
        await wifi.refreshIfaceState();
    }
    assert.deepEqual(lost, [[true, tello.ssid], [false, 'Internet']]);
});

test('only consecutive state query failures or a confirmed loss end a connection', async t => {
    const {wifi, state} = await connectDevice(t, 'Internet');
    const query = wifi._queryIfaceState;
    const fail = async () => ({
        success: false, msg: 'netsh failed', ssid: null, connection: 'disconnected', power: false
    });
    const {host} = wifi.connectionState.network;
    const lost = [];
    wifi.event.on('disconnected', () => lost.push(true));
    for (let i = 0; i < 3; i++) {
        wifi._queryIfaceState = fail;
        await wifi.refreshIfaceState();
        await wifi.refreshIfaceState();
        wifi._queryIfaceState = query;
        await wifi.refreshIfaceState();
    }
    assert.equal(wifi.connectionState.connected, true);
    assert.equal(wifi.connectionState.network.host, host);
    assert.deepEqual(lost, []);

    wifi._queryIfaceState = fail;
    for (let i = 0; i < 3; i++) await wifi.refreshIfaceState();
    assert.equal(wifi.connectionState.connected, false);
    assert.deepEqual(lost, [true]);

    // A loss that the query confirms ends it at once.
    wifi._queryIfaceState = query;
    Object.assign(state, {ssid: 'Tello', connection: 'connected'});
    await wifi.refreshIfaceState();
    Object.assign(state, {ssid: null, connection: 'disconnected'});
    await wifi.refreshIfaceState();
    assert.deepEqual(lost, [true, true]);
});
