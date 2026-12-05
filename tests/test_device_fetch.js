const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

test('device test script fetches and displays the response with the built-in fetch', async t => {
    const requests = [];
    const server = http.createServer((request, response) => {
        requests.push({method: request.method, url: request.url});
        response.end('mock response');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    }));

    const logs = [];
    const sourcePath = path.join(__dirname, '../src/jtDevice/test.js');
    const source = fs.readFileSync(sourcePath, 'utf8');
    await vm.runInNewContext(source, {
        console: {log: (...args) => logs.push(args)},
        fetch: (url, options) => {
            assert.equal(url, 'http://localhost:4989/jtDev/microbit/target');
            return globalThis.fetch(`http://127.0.0.1:${server.address().port}/jtDev/microbit/target`, options);
        }
    }, {filename: sourcePath});

    assert.deepEqual(requests, [{method: 'GET', url: '/jtDev/microbit/target'}]);
    assert.deepEqual(logs, [['result:', 'mock response']]);
});
