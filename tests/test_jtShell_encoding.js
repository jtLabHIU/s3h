const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const {once} = require('node:events');
const Module = require('node:module');
const test = require('node:test');

const shellPath = require.resolve('../src/jtShell');
const japaneseCp932 = Buffer.from('93fa967b8cea', 'hex');
const japanese = '日本語';

function loadShell(execError = null, realProcess = false) {
    const mocks = {
        './jtDebugConsole': {logger: {log: () => {}}},
        child_process: {
            spawn: () => childProcess.spawn(process.execPath, [
                '-e',
                'process.stdout.write("x".repeat(2097152)); process.stderr.write("y".repeat(2097152));'
            ]),
            spawnSync: () => ({
                status: 0,
                stdout: japaneseCp932,
                stderr: japaneseCp932
            }),
            exec: (command, options, callback) => {
                callback(execError, Buffer.from(japanese), Buffer.from(japanese));
            }
        }
    };
    if (realProcess) delete mocks.child_process;
    const originalLoad = Module._load;
    Module._load = function(request, parent, ...args) {
        if (parent && parent.filename === shellPath && Object.hasOwn(mocks, request)) {
            return mocks[request];
        }
        return originalLoad.call(this, request, parent, ...args);
    };
    delete require.cache[shellPath];
    try {
        return require(shellPath);
    } finally {
        Module._load = originalLoad;
        delete require.cache[shellPath];
    }
}

test('jtShell decodes CP932 and UTF-8 buffers', () => {
    const {shell} = loadShell();
    assert.equal(shell.transCodepage(japaneseCp932, 932), japanese);
    assert.equal(shell.transCodepage(Buffer.from(japanese), 65001), japanese);
    assert.equal(shell.transCodepage(Buffer.from(japanese), 'utf8'), japanese);
});

test('syncExec honors decodePage for command output', () => {
    const {shell} = loadShell();
    const result = shell.syncExec('fixture', {decodePage: 932});
    assert.equal(result.status, 0);
    assert.equal(result.stdout, japanese);
    assert.equal(result.stderr, japanese);
});

test('exec decodes command output using the active code page', async () => {
    const {shell} = loadShell();
    await new Promise((resolve, reject) => {
        shell.exec('fixture', (error, stdout, stderr) => {
            try {
                assert.equal(error, null);
                assert.equal(stdout, japanese);
                assert.equal(stderr, japanese);
                resolve();
            } catch (assertionError) {
                reject(assertionError);
            }
        });
    });
});

test('exec passes command failures to callers', async () => {
    const failure = Object.assign(new Error('command failed'), {code: 7});
    const {shell} = loadShell(failure);
    await new Promise((resolve, reject) => {
        shell.exec('fixture', error => {
            try {
                assert.equal(error, failure);
                assert.equal(error.code, 7);
                resolve();
            } catch (assertionError) {
                reject(assertionError);
            }
        });
    });
});

test('spawn streams multi-megabyte output without exec buffering', async () => {
    const {shell} = loadShell();
    const child = shell.spawn('fixture');
    let stdoutLength = 0;
    let stderrLength = 0;
    child.stdout.on('data', data => { stdoutLength += data.length; });
    child.stderr.on('data', data => { stderrLength += data.length; });
    const [code] = await once(child.process, 'close');
    assert.equal(code, 0);
    assert.equal(stdoutLength, 2097152);
    assert.equal(stderrLength, 2097152);
});

test('execFilePromise passes arguments literally without a command shell', async () => {
    const {shell} = loadShell(null, true);
    const args = ['x" & echo injected & "', '%PATH%', 'a b', '^|<>&', '日本語', 'end\\'];
    const result = await shell.execFilePromise(process.execPath, [
        '-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', ...args
    ]);
    assert.equal(result.error, null);
    assert.deepEqual(JSON.parse(result.stdout), args);
});

test('execFilePromise decodes UTF-8 and CP932 output and reports failure', async () => {
    const {shell} = loadShell(null, true);
    for (const hex of [japaneseCp932.toString('hex'), Buffer.from(japanese).toString('hex')]) {
        const result = await shell.execFilePromise(process.execPath, [
            '-e', `process.stdout.write(Buffer.from("${hex}", "hex")); process.exitCode = 3`
        ]);
        assert.equal(result.stdout, japanese);
        assert.equal(result.error.code, 3);
    }
});
