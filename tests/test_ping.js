const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const {EventEmitter} = require('node:events');
const Module = require('node:module');
const os = require('node:os');
const test = require('node:test');
const iconv = require('iconv-lite');

const netUtilPath = require.resolve('../src/jtNetUtil');

function setup(t, output, error = null) {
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
        './jtShell': {syncExec: () => {}},
        './jtDevice/jtSleep': {},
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
