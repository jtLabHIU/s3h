const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const {EventEmitter} = require('node:events');
const Module = require('node:module');
const os = require('node:os');
const test = require('node:test');
const iconv = require('iconv-lite');

const netUtilPath = require.resolve('../src/jtNetUtil');

function setup(t, output, error = null, syncExec = () => {}, sleep = async () => {}) {
    const originalSpawn = childProcess.spawn;
    const originalPlatform = os.platform;
    const calls = [];
    os.platform = () => 'win32';
    childProcess.spawn = (command, args) => {
        calls.push({command, args});
        const process = new EventEmitter();
        process.stdout = new EventEmitter();
        process.stderr = new EventEmitter();
        setImmediate(() => {
            if (error) {
                process.emit('error', error);
            } else {
                process.stdout.emit('data', iconv.encode(output, 'cp932'));
            }
            process.emit('close', error ? 1 : 0);
        });
        return process;
    };

    const mocks = {
        './jtShell': {syncExec},
        './jtDevice/jtSleep': sleep,
        './jtDebugConsole': {logger: {log: () => {}}}
    };
    const originalLoad = Module._load;
    Module._load = function(request, parent, ...args) {
        if (parent && parent.filename === netUtilPath && Object.hasOwn(mocks, request)) {
            return mocks[request];
        }
        return originalLoad.call(this, request, parent, ...args);
    };
    delete require.cache[netUtilPath];
    let NetUtil;
    try {
        NetUtil = require(netUtilPath);
    } finally {
        Module._load = originalLoad;
    }
    t.after(() => {
        childProcess.spawn = originalSpawn;
        os.platform = originalPlatform;
        delete require.cache[netUtilPath];
    });
    return {NetUtil, calls};
}

test('network interface lookup retains CP932 decoding for ipconfig', t => {
    const calls = [];
    const {NetUtil} = setup(t, '', null, (command, options) => {
        calls.push({command, options});
        if (command === 'ipconfig /all') {
            return {stdout: 'Wireless LAN adapter 日本語:\r\n   Physical Address . . . : 60-60-1F-D2-D5-55\r\n'};
        }
        return {stdout: '  11  25  connected  日本語\r\n'};
    });

    const interfaces = new NetUtil().getLowerInterfaces();
    assert.deepEqual(calls, [
        {command: 'ipconfig /all', options: {decodePage: 932}},
        {command: 'netsh interface ipv4 show interfaces', options: undefined}
    ]);
    assert.equal(interfaces[0].name, '日本語');
    assert.equal(interfaces[0].connected, true);
});

test('IP lookup reuses the same adapter information for multiple addresses', t => {
    const calls = [];
    const {NetUtil} = setup(t, '', null, command => {
        calls.push(command);
        return {stdout: command === 'ipconfig /all' ?
            'Ethernet adapter Example:\r\n   Physical Address . . . : 60-60-1F-D2-D5-55\r\n' :
            '  11  25  connected  Example\r\n'};
    });
    const originalNetworkInterfaces = os.networkInterfaces;
    os.networkInterfaces = () => ({
        Example: [
            {internal: false, family: 'IPv4', address: '192.0.2.1', netmask: '255.255.255.0', mac: '60:60:1f:d2:d5:55'},
            {internal: false, family: 'IPv6', address: '2001:db8::1', netmask: 'ffff:ffff::', mac: '60:60:1f:d2:d5:55'}
        ]
    });
    t.after(() => { os.networkInterfaces = originalNetworkInterfaces; });

    assert.deepEqual(new NetUtil().getIP(), {
        address: ['192.0.2.1', '2001:db8::1'],
        toString: '192.0.2.1 (ethernet) / 2001:db8::1 (ethernet)'
    });
    assert.deepEqual(calls, ['ipconfig /all', 'netsh interface ipv4 show interfaces']);
});

test('Japanese Windows ping reply is detected despite non-UTF-8 text', async t => {
    const output = [
        '192.0.2.1 に ping を送信しています 32 バイトのデータ:',
        '192.0.2.1 からの応答: バイト数 =32 時間 <1ms TTL=128',
        '192.0.2.1 の ping 統計:',
        '    パケット数: 送信 = 1、受信 = 1、損失 = 0 (0% の損失)',
        'ラウンド トリップの概算時間 (ミリ秒):',
        '    最小 = 0ms、最大 = 0ms、平均 = 0ms'
    ].join('\r\n');
    const {NetUtil, calls} = setup(t, output);
    const util = new NetUtil('192.0.2.1');
    const result = await util.ping('192.0.2.1');
    assert.equal(result.alive, true);
    assert.equal(result.time, 1);
    assert.ok(result.output.includes('\uFFFD'));
    assert.equal(await util.isAlive(), true);
    assert.deepEqual(calls.map(call => call.args.slice(-1)), [['192.0.2.1'], ['192.0.2.1']]);
});

test('Japanese Windows timeout and unreachable replies are not alive', async t => {
    for (const [name, reply] of [
        ['timeout', '要求がタイムアウトしました。'],
        ['unreachable', '192.0.2.254 からの応答: 宛先ホストに到達できません。']
    ]) {
        await t.test(name, async t => {
            const output = [
                '192.0.2.1 に ping を送信しています 32 バイトのデータ:',
                reply,
                '192.0.2.1 の ping 統計:',
                '    パケット数: 送信 = 1、受信 = 0、損失 = 1 (100% の損失)'
            ].join('\r\n');
            const {NetUtil} = setup(t, output);
            const util = new NetUtil('192.0.2.1');
            assert.equal((await util.ping('192.0.2.1')).alive, false);
            assert.equal(await util.isAlive(), false);
        });
    }
});

test('failure to launch ping is reported', async t => {
    const {NetUtil} = setup(t, '', new Error('spawn failed'));
    await assert.rejects(new NetUtil().ping('192.0.2.1'), /error while executing the ping program/);
});

test('a watched host is given up only after 15 seconds without a reply', async t => {
    for (const [name, replyAfter, stopAfter, alive, least, most] of [
        ['no reply', Infinity, Infinity, false, 15000, 16000],
        ['late reply', 14000, Infinity, true, 14000, 15000],
        ['stopped', Infinity, 5000, false, 5000, 6000]
    ]) {
        await t.test(name, async t => {
            let elapsed = 0;
            t.mock.method(Date, 'now', () => elapsed);
            let dead = null;
            const {NetUtil} = setup(t, '', null, undefined, async ms => {
                elapsed += ms + 700;
                if (elapsed >= stopAfter) util._watchdogTerminater = true;
            });
            const util = new NetUtil('192.0.2.1');
            const probe = t.mock.method(require('ping').promise, 'probe', async () => ({alive: elapsed >= replyAfter}));
            t.mock.timers.enable({apis: ['setInterval']});
            util.event.on('dead', () => { dead = true; });
            util.event.on('born', () => { dead = false; });
            util.startWatchdog();
            t.mock.timers.tick(1000);
            for (let i = 0; i < 1000 && dead === null; i++) await Promise.resolve();
            util.stopWatchdog();
            t.mock.timers.tick(1000);
            assert.equal(dead, !alive);
            assert.ok(probe.mock.callCount() > 1);
            assert.ok(elapsed >= least && elapsed <= most, `gave up after ${elapsed} ms`);
        });
    }
});
