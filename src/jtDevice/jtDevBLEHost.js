/**
 * @file jtDevice: supervisor of the Bluetooth LE host process
 *      jtDevBLEHost.js
 * @module ./jtDevice/jtDevBLEHost
 * @version 0.01.261208a
 * @author TANAHASHI, Jiro <jt@do-johodai.ac.jp>
 * @license MIT (see 'LICENSE' file)
 * @copyright (C) 2026 jtLab, Hokkaido Information University
 *
 * Runs in the Electron main process. Starts jtDevBLE.js as a utility process on
 * first use, forwards requests to it, fails pending requests when it exits and
 * restarts it after an unexpected exit. noble is never loaded in this process.
 */
'use strict';

const {EventEmitter} = require('node:events');
const path = require('node:path');

const HOST_SCRIPT = path.join(__dirname, 'jtDevBLE.js');
const RESTART_DELAYS_MS = [1000, 2000, 5000, 10000];

/**
 * @fires jtDevBLEHost#notification {name, characteristic, hex}
 * @fires jtDevBLEHost#disconnected {name, reason}
 * @fires jtDevBLEHost#exit {code, expected}
 */
class jtDevBLEHost extends EventEmitter{
    /**
     * @param {object} [options]
     * @param {function(string, string[], object): object} [options.fork] - utilityProcess.fork compatible
     * @param {string} [options.script] - host entry point
     * @param {number[]} [options.restartDelays] - delays before each restart attempt
     * @param {function(...*)} [options.log]
     */
    constructor({fork, script = HOST_SCRIPT, restartDelays = RESTART_DELAYS_MS, log} = {}){
        super();
        this._fork = fork || ((...args) => require('electron').utilityProcess.fork(...args));
        this._script = script;
        this._restartDelays = restartDelays;
        this._log = log || ((...args) => console.log('jtDevBLEHost:', ...args));
        this._child = null;
        this._starting = null;
        this._pending = new Map();
        this._nextId = 1;
        this._stopped = false;
        this._restartTimer = null;
        this._restarts = 0;
        this._connectedName = null;
        this.generation = 0;
    }

    /** @type {boolean} */
    get running(){
        return Boolean(this._child);
    }

    /** advertisement name of the connected micro:bit, or null */
    get connectedName(){
        return this._connectedName;
    }

    /**
     * start the host process if it is not running
     * @returns {Promise<object>} the host's ready message
     */
    start(){
        if (this._stopped) return Promise.reject(new Error('Bluetooth host is stopped.'));
        if (this._starting) return this._starting;
        if (this._child) return Promise.resolve(this._readyMessage);
        this.generation++;
        const generation = this.generation;
        const env = {...process.env};
        if (process.platform === 'win32') env.NOBLE_BINDINGS = 'win';
        // Pipe the host output through this process: 'inherit' does not reach the
        // terminal when s3h is started by jtScratch start s3h.
        const child = this._fork(this._script, [], {
            serviceName: 'jtS3H Bluetooth host',
            stdio: 'pipe',
            env
        });
        this._child = child;
        this._forwardOutput(child.stdout);
        this._forwardOutput(child.stderr);
        this._starting = new Promise((resolve, reject) => {
            child.once('exit', code => reject(new Error(`Bluetooth host exited before ready (code ${code}).`)));
            child.on('message', message => {
                if (message && message.event === 'ready') {
                    this._readyMessage = message;
                    this._restarts = 0;
                    this._log('host ready', {generation, pid: message.pid, noble: message.noble});
                    resolve(message);
                    return;
                }
                this._onMessage(message);
            });
        });
        child.on('exit', code => this._onExit(child, generation, code));
        const starting = this._starting;
        starting.then(() => {
            if (this._starting === starting) this._starting = null;
        }, () => {
            if (this._starting === starting) this._starting = null;
        });
        return starting;
    }

    // Log each line of a host output stream with a prefix.
    _forwardOutput(stream){
        if (!stream) return;
        let buffered = '';
        stream.setEncoding('utf8');
        stream.on('data', chunk => {
            buffered += chunk;
            const lines = buffered.split(/\r?\n/);
            buffered = lines.pop();
            for (const line of lines) {
                if (line) this._log('[BLE]', line);
            }
        });
        stream.on('end', () => {
            if (buffered) this._log('[BLE]', buffered);
            buffered = '';
        });
    }

    _onMessage(message){
        if (!message) return;
        if (message.event === 'notification') {
            this.emit('notification', message);
            return;
        }
        if (message.event === 'disconnected') {
            this._connectedName = null;
            this.emit('disconnected', message);
            return;
        }
        const pending = this._pending.get(message.id);
        if (!pending) return;
        this._pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.ok) pending.resolve(message.result);
        else pending.reject(new Error(message.error));
    }

    // Fail every in-flight request so that callers never wait for a dead host.
    _onExit(child, generation, code){
        if (this._child !== child) return;
        this._child = null;
        const expected = this._stopped;
        this._log('host exit', {generation, code, codeHex: (code >>> 0).toString(16), expected});
        for (const [id, pending] of this._pending) {
            clearTimeout(pending.timer);
            pending.reject(new Error(`Bluetooth host exited (code ${code}) during request ${id}.`));
        }
        this._pending.clear();
        if (this._connectedName) {
            const name = this._connectedName;
            this._connectedName = null;
            this.emit('disconnected', {name, reason: `Bluetooth host exited (code ${code}).`});
        }
        this.emit('exit', {code, expected});
        if (!expected) this._scheduleRestart();
    }

    _scheduleRestart(){
        const delay = this._restartDelays[Math.min(this._restarts, this._restartDelays.length - 1)];
        this._restarts++;
        this._log('restart scheduled', {delay});
        this._restartTimer = setTimeout(() => {
            this._restartTimer = null;
            if (this._stopped || this._child) return;
            this.start().catch(error => {
                this._log('restart failed', error.message);
            });
        }, delay);
    }

    /**
     * send a request to the host, starting it if needed
     * @param {string} type
     * @param {object} [params]
     * @param {number} [timeoutMs]
     */
    async request(type, params = {}, timeoutMs = 10000){
        await this.start();
        const child = this._child;
        if (!child) throw new Error('Bluetooth host is not running.');
        const id = this._nextId++;
        const result = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this._pending.delete(id);
                reject(new Error(`Bluetooth host request timed out: ${type}`));
            }, timeoutMs);
            this._pending.set(id, {resolve, reject, timer});
            child.postMessage({id, type, params});
        });
        if (type === 'connect') this._connectedName = result.name;
        if (type === 'disconnect') this._connectedName = null;
        return result;
    }

    scan(seconds = 5){
        return this.request('scan', {seconds}, (seconds + 10) * 1000);
    }

    connect(name, timeoutMs = 30000){
        return this.request('connect', {name, timeoutMs}, timeoutMs + 15000);
    }

    disconnect(){
        if (!this._child) {
            this._connectedName = null;
            return Promise.resolve({disconnected: false, name: null});
        }
        return this.request('disconnect', {}, 10000);
    }

    read(characteristic){
        return this.request('read', {characteristic});
    }

    write(characteristic, hex){
        return this.request('write', {characteristic, hex});
    }

    /**
     * stop the host process and do not restart it
     */
    async stop(){
        if (this._child) {
            await this.disconnect().catch(error => this._log('disconnect on stop failed', error.message));
        }
        this._stopped = true;
        clearTimeout(this._restartTimer);
        this._restartTimer = null;
        const child = this._child;
        if (child) {
            const exited = new Promise(resolve => child.once('exit', resolve));
            child.kill();
            await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3000))]);
        }
    }
}

module.exports = jtDevBLEHost;
