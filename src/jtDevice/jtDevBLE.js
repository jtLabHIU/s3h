/**
 * @file jtDevice: Bluetooth LE host process
 *      jtDevBLE.js
 * @module ./jtDevice/jtDevBLE
 * @version 0.01.261208a
 * @author TANAHASHI, Jiro <jt@do-johodai.ac.jp>
 * @license MIT (see 'LICENSE' file)
 * @copyright (C) 2019-2026 jtLab, Hokkaido Information University
 *
 * This file is the entry point of an Electron utility process started by
 * jtDevBLEHost.js. It is the only place in s3h that loads noble, so a native
 * crash in noble ends this process alone and the main process survives.
 *
 * Messages from the main process: {id, type, params}
 * Responses to the main process:  {id, ok, result} or {id, ok: false, error}
 * Events to the main process:     {event: 'ready' | 'notification' | 'disconnected', ...}
 * GATT values cross the process boundary as hex strings.
 */
'use strict';

const MICROBIT_NAME_PREFIX = 'BBC micro:bit';

/**
 * characteristics whose notifications the clients use; the others, such as the
 * magnetometer data and bearing sent every 20 ms, are read when needed instead.
 * microbitEvent notifies only the events that a client asks for (clientRequirements);
 * uartTx carries the replies and events of the jtScratch micro:bit (UART) program.
 */
const SUBSCRIBED_CHARACTERISTICS = ['buttonAState', 'buttonBState', 'magnetometerCalibration', 'microbitEvent',
    'uartTx'];

/**
 * characteristics left unsubscribed on a micro:bit with the UART service: the UART program
 * does not use the events, and subscribing to them makes a micro:bit V1 run out of memory
 * (error 020) on its first UART command
 */
const UNSUBSCRIBED_WITH_UART = ['microbitEvent'];

/** error code that jtDevMicrobit gives when the micro:bit drops the link */
const DISCONNECTED = 'MICROBIT_DISCONNECTED';

/** time for the response to reach the main process before this process ends (ms) */
const EXIT_DELAY = 200;

/**
 * BLE host: owns at most one micro:bit connection.
 * The transport is injected so that the logic can be tested without Electron.
 */
class jtDevBLE{
    /**
     * @param {object} options
     * @param {function(object)} options.send - posts a message to the main process
     * @param {function(): object} [options.loadNoble] - returns the noble module
     * @param {function(): Function} [options.loadMicrobit] - returns the jtDevMicrobit class
     * @param {function(number)} [options.exit] - ends this process
     */
    constructor({send, loadNoble, loadMicrobit, exit}){
        this._send = send;
        this._requireNoble = loadNoble || (() => require('@abandonware/noble'));
        this._loadMicrobit = loadMicrobit || (() => require('./jtDevMicrobit'));
        this._exit = exit || (code => process.exit(code));
        // noble whose adapter state is watched, and whether its adapter has been powered on
        this._watchedNoble = null;
        this._adapterWasOn = false;
        this._exiting = false;
        this._client = null;
        this._name = null;
        this._busy = null;
        this._handlers = {
            ping: () => ({pong: true, pid: process.pid}),
            scan: params => this.scan(params),
            connect: params => this.connect(params),
            disconnect: () => this.disconnect(),
            status: () => this.status(),
            read: params => this.read(params),
            write: params => this.write(params)
        };
    }

    /**
     * handle one request message and post its response
     * @param {object} message {id, type, params}
     */
    async handle(message){
        const {id, type, params} = message || {};
        const handler = this._handlers[type];
        if (!handler) {
            this._send({id, ok: false, error: `Unknown request: ${type}`});
            return;
        }
        try {
            this._send({id, ok: true, result: await handler(params || {})});
        } catch (error) {
            this._send({id, ok: false, error: String(error && error.message || error)});
            if (type === 'scan' || type === 'connect') this._renewWithoutAdapter();
        }
    }

    /**
     * noble on Windows looks for an adapter only once when one is added, before it is ready, and
     * stays "unsupported" for good. So when a scan or a connection fails in that state, end this
     * process after the response; the host starts a fresh one, which finds an adapter added since.
     */
    _renewWithoutAdapter(){
        const noble = this._watchedNoble;
        if (!noble || noble.state !== 'unsupported' || this._exiting) return;
        this._exiting = true;
        console.log('No Bluetooth adapter; restarting the Bluetooth host to look for one again');
        setTimeout(() => this._exit(0), EXIT_DELAY);
    }

    // Scanning and connecting both drive the adapter, so run only one at a time.
    /**
     * load noble and watch its adapter state once
     * @returns {object} noble
     */
    _loadNoble(){
        const noble = this._requireNoble();
        if (this._watchedNoble !== noble) {
            this._watchedNoble = noble;
            this._adapterWasOn = noble.state === 'poweredOn';
            noble.on('stateChange', state => this._onAdapterState(state));
        }
        return noble;
    }

    /**
     * After the adapter is turned off and on again, noble on Windows can no longer finish
     * connecting, and the failed attempt keeps holding the micro:bit, which then stops
     * advertising until this process ends. So end this process when an adapter that has
     * been powered on leaves that state; the host starts a fresh one with a new noble.
     * An adapter that is off from the start does not end it, to avoid restarting in a loop.
     * @param {string} state
     */
    _onAdapterState(state){
        if (state === 'poweredOn') {
            this._adapterWasOn = true;
        } else if (state !== 'unknown' && this._adapterWasOn && !this._exiting) {
            this._exiting = true;
            console.log(`Bluetooth adapter state: ${state}; restarting the Bluetooth host`);
            this._exit(0);
        }
    }

    async _exclusive(label, task){
        if (this._busy) throw new Error(`Bluetooth is busy: ${this._busy}`);
        this._busy = label;
        try {
            return await task();
        } finally {
            this._busy = null;
        }
    }

    /**
     * list advertised micro:bit names
     * @param {object} params
     * @param {number} [params.seconds=5] scan duration (1..30)
     * @returns {Promise<{names: string[]}>}
     */
    async scan({seconds = 5}){
        if (this._client) throw new Error('Disconnect the micro:bit before scanning.');
        const duration = Math.min(Math.max(Number(seconds) || 5, 1), 30) * 1000;
        return this._exclusive('scan', async () => {
            const noble = this._loadNoble();
            await this._waitPoweredOn(noble);
            const names = new Set();
            const onDiscover = peripheral => {
                const name = peripheral.advertisement && peripheral.advertisement.localName;
                if (name && name.startsWith(MICROBIT_NAME_PREFIX)) names.add(name);
            };
            noble.on('discover', onDiscover);
            try {
                await noble.startScanningAsync([], true);
                await new Promise(resolve => setTimeout(resolve, duration));
            } finally {
                noble.removeListener('discover', onDiscover);
                await noble.stopScanningAsync().catch(() => {});
            }
            return {names: [...names].sort()};
        });
    }

    async _waitPoweredOn(noble){
        const end = Date.now() + 5000;
        while (noble.state !== 'poweredOn') {
            if (Date.now() >= end) {
                throw new Error(`Bluetooth adapter is not powered on: ${noble.state}`);
            }
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    }

    /**
     * connect, wait for the whole service discovery, then subscribe to every
     * notifiable characteristic before reporting success, so that no subscription
     * is in flight when a later write makes the device stall
     * @param {object} params
     * @param {string} params.name exact advertisement name
     * @param {number} [params.timeoutMs=30000]
     */
    async connect({name, timeoutMs = 30000}){
        if (typeof name !== 'string' || !name.startsWith(MICROBIT_NAME_PREFIX)) {
            throw new Error(`An exact micro:bit advertisement name is required: ${name}`);
        }
        if (this._client) throw new Error(`Already connected: ${this._name}`);
        return this._exclusive('connect', async () => {
            this._loadNoble();
            const Microbit = this._loadMicrobit();
            const deadline = Date.now() + timeoutMs;
            try {
                return await this._connectOnce(Microbit, name, timeoutMs);
            } catch (error) {
                // Reconnecting right after a disconnect sometimes loses the new link during
                // setup, presumably while Windows is still closing the previous one; try once more.
                const remaining = deadline - Date.now();
                if (error.code !== DISCONNECTED || remaining <= 0) throw error;
                console.log(`micro:bit disconnected while connecting; retrying: ${name}`);
                return await this._connectOnce(Microbit, name, remaining);
            }
        });
    }

    /**
     * one connection attempt; on failure the client is closed and the host stays disconnected
     * @param {Function} Microbit jtDevMicrobit class
     * @param {string} name exact advertisement name
     * @param {number} timeoutMs
     * @returns {Promise<{name: string, subscribed: string[]}>}
     */
    async _connectOnce(Microbit, name, timeoutMs){
        const client = new Microbit(name);
        client.onNotification = (characteristic, data) => {
            if (this._client !== client) return;
            this._send({event: 'notification', name, characteristic,
                hex: Buffer.from(data).toString('hex')});
        };
        client.onDisconnect = error => {
            if (this._client !== client) return;
            this._client = null;
            this._name = null;
            this._send({event: 'disconnected', name, reason: error.message});
        };
        try {
            await client.waitReady(timeoutMs, []);
            const subscribed = [];
            const notifiable = client.notifiableCharacteristics();
            const uart = notifiable.includes('uartTx');
            const wanted = SUBSCRIBED_CHARACTERISTICS.filter(name => notifiable.includes(name) &&
                !(uart && UNSUBSCRIBED_WITH_UART.includes(name)));
            for (const characteristic of wanted) {
                await client.subscribe(characteristic);
                subscribed.push(characteristic);
            }
            this._client = client;
            this._name = name;
            return {name, subscribed};
        } catch (error) {
            await client.close(false).catch(() => {});
            throw error;
        }
    }

    async disconnect(){
        const client = this._client;
        const name = this._name;
        this._client = null;
        this._name = null;
        if (client) await client.close(false);
        return {disconnected: Boolean(client), name};
    }

    status(){
        return {connected: Boolean(this._client), name: this._name, busy: this._busy};
    }

    _requireClient(){
        if (!this._client) throw new Error('micro:bit is not connected.');
        return this._client;
    }

    async read({characteristic}){
        const data = await this._requireClient().read(characteristic);
        return {hex: Buffer.from(data).toString('hex')};
    }

    async write({characteristic, hex}){
        if (typeof hex !== 'string' || !/^([0-9a-fA-F]{2})*$/.test(hex)) {
            throw new Error('Write data must be an even-length hex string.');
        }
        await this._requireClient().write(characteristic, Buffer.from(hex, 'hex'));
        return {written: hex.length / 2};
    }

    /**
     * report whether noble and its binding load (no scan or connection)
     * @returns {object}
     */
    probeNoble(){
        try {
            const noble = this._loadNoble();
            return {loaded: true, binding: noble._bindings && noble._bindings.constructor.name};
        } catch (error) {
            return {loaded: false, error: String(error && error.message || error)};
        }
    }
}

module.exports = jtDevBLE;

// Entry point when started with utilityProcess.fork().
if (process.parentPort) {
    const parentPort = process.parentPort;
    const host = new jtDevBLE({send: message => parentPort.postMessage(message)});
    parentPort.on('message', event => host.handle(event.data));
    parentPort.postMessage({event: 'ready', pid: process.pid, versions: {
        node: process.versions.node, electron: process.versions.electron
    }, noble: host.probeNoble()});
}
