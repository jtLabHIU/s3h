/**
 * @file Synchronized WebSocket repeater to native socket
 *      jtWebSockRepeater.js
 * @module ./jtWebSockRepeater
 * @version 2.13.261206a
 * @author TANAHASHI, Jiro <jt@do-johodai.ac.jp>
 * @license MIT (see 'LICENSE' file)
 * @copyright (C) 2019-2026 jtLab, Hokkaido Information University
 */

const iconv = require('iconv-lite');
const ws = require('ws');
const net = require('net');
const dgram = require('dgram');
const fs = require('fs');
const path = require('path');
const wifi = require('./jtWiFi');
const sleep = require('./jtSleep');
const { jtShell } = require('./jtShell');
const { logger } = require('./jtDebugConsole');
const { meshServer, readMeshPackets, parseMeshMessage } = require('./jtMesh');

/**
 * hide the password of the Tello Wi-Fi commands `wifi <SSID> <password>` and
 * `ap <SSID> <password>` for logs; the command sent to Tello is not changed
 * @param {string} command - a command from the helper
 * @returns {string} - the command with `***` for the password
 */
function maskSecrets(command){
    if(typeof command !== 'string') return command;
    return command.replace(/^(\s*(?:wifi|ap)\s+\S+\s+)\S[\s\S]*$/, '$1***');
}
const NetUtil = require('./jtNetUtil');

// Accept WebSocket clients on this PC only.
const COMM_HOST = '127.0.0.1';

/**
 * check the Origin header so that web sites opened in a browser on this PC cannot control devices
 * @param {string} [origin] - Origin header of the WebSocket request
 * @returns {boolean} - true for Scratch Desktop, a local editor, or a client other than a browser
 */
function isLocalOrigin(origin){
    // Browsers always send Origin, and Scratch Desktop sends file:// because it loads local files.
    if(origin === undefined || origin === 'file://'){
        return true;
    }
    try{
        const url = new URL(origin);
        return ['http:', 'https:'].includes(url.protocol) &&
            ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    }catch(e){
        return false;
    }
}

// A single ping can be lost on a crowded Wi-Fi, so try this many times before reporting a failure.
const ALIVE_PING_TRIES = 3;

// Tello may send a second reply after an error; wait this long (milliseconds) and discard it.
const ERROR_SETTLE_TIME = 300;
// On the ground, `land` gets `error` and then `ok` 600 to 720 ms after it was sent. Wait longer only
// for it, because the next command can be an urgent one during a flight.
const LAND_ERROR_SETTLE_TIME = 1000;

/**
 * tell whether a Tello command asks for a value, for example `battery?`
 * @param {string} command - Tello command
 * @returns {boolean}
 */
function isQuery(command){
    return command.trim().endsWith('?');
}

/** Tello commands of SDK 2.0 and later (Tello EDU, RoboMaster TT) that SDK 1.3 (Tello) does not have */
const SDK2_COMMANDS = ['stop', 'jump', 'mon', 'moff', 'mdirection', 'ap', 'sdk?', 'sn?'];

/**
 * tell whether a Tello command needs SDK 2.0 or later (Tello EDU, RoboMaster TT)
 * @param {string} command - Tello command
 * @returns {boolean}
 */
function needsSdk2(command){
    const words = command.trim().split(/\s+/);
    if(SDK2_COMMANDS.includes(words[0])){
        return true;
    }
    // `go` and `curve` with a mission pad ID such as `m1` as the last argument
    return ['go', 'curve'].includes(words[0]) && /^m-?\d+$/.test(words[words.length - 1]);
}

/**
 * tell whether data from the Tello command port is a text reply of the SDK
 *  - Tello sometimes sends binary data, such as `cc 18 01 b9 88 56 ...` before the `ok` to `command`.
 *    Text replies are valid UTF-8 without control characters other than tabs and line breaks.
 * @param {Buffer} data - data received from Tello
 * @returns {boolean}
 */
function isTextReply(data){
    const text = data.toString('utf8');
    return Buffer.from(text, 'utf8').equals(data) && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text);
}

/**
 * tell whether a reply to `sdk?` means that Tello has only SDK 1.3
 *  - Tello EDU replies `20` and RoboMaster TT `30`. The states cannot tell: SDK 2.0 states lack
 *    `mid` (mission pad ID) while the detection is disabled, as SDK 1.3 states always do.
 * @param {string} message - reply from Tello
 * @returns {boolean}
 */
function isSdk1Reply(message){
    return /^unknown command/i.test(message.trim());
}

// How long to wait for a reply (milliseconds). A motion replies after it is finished, so leave
// time for the longest one (500 cm) at 20 cm/s; Scratch must wait longer than this.
const MOTION_TIMEOUT = 30000;
const SETTING_TIMEOUT = 10000;
const QUERY_TIMEOUT = 3000;

/** micro:bit notifications that are queued instead of overwritten: each one is an event */
const QUEUED_NOTIFICATIONS = ['microbitEvent'];
/** the queue keeps the latest 64 events of 4 bytes */
const MAX_QUEUED_HEX = 64 * 8;
/** a UART write carries up to 20 bytes */
const UART_CHUNK = 20;
/** the micro:bit (UART) program receives a line of up to 61 bytes with its newline; a longer line
 *  stops it until it is reset */
const MAX_UART_LINE = 61;
/** the micro:bit (UART) program replies after a command finishes, such as a scrolled text, a melody
 *  or the compass calibration */
const UART_TIMEOUT = 180000;
/** the micro:bit V2 sometimes stops sending over UART for good while the link stays up (the runtime
 *  waits for a confirmation that never comes) and starts again on a disconnect: when a sensor read
 *  has waited this long and nothing came from the micro:bit meanwhile, ask it for its version */
const UART_STALL_AFTER = 10000;
/** the version comes back at once; with no answer by then, the micro:bit has stopped sending and is
 *  reconnected (the program does not answer during the compass calibration either) */
const UART_PROBE_TIMEOUT = 5000;
/** the queue keeps the latest 64 events of the micro:bit (UART) program */
const MAX_UART_EVENTS = 64;

/**
 * get how long to wait for the reply to a Tello command
 * @param {string} command - Tello command
 * @returns {number} - milliseconds
 */
function replyTimeout(command){
    if(isQuery(command)){
        return QUERY_TIMEOUT;
    }
    if(/^(command|streamon|streamoff|speed|mon|moff|mdirection|wifi|ap)\b/.test(command)){
        return SETTING_TIMEOUT;
    }
    return MOTION_TIMEOUT;
}

/**
 * tell whether a reply cannot belong to the command
 *  - Tello replies do not name their command, so a reply left over from another command can arrive
 * @param {string} command - Tello command
 * @param {string} message - reply from Tello
 * @returns {boolean}
 */
function isUnrelatedReply(command, message){
    const reply = message.trim();
    // `stop` is sent at once without a wait, and these replies name it. RoboMaster TT replies `ok` and
    // then `forced stop`, more than a second apart at times, and Tello replies `unknown command: stop`.
    if(/^(forced stop|unknown command: stop)$/i.test(reply)){
        return true;
    }
    if(command === 'command'){
        // Tello may send other data before it enters the command mode.
        return reply !== 'ok';
    }
    if(isQuery(command)){
        return /^ok\b/i.test(reply);
    }
    // A value such as `87`, `100.0` or `12s` belongs to a query.
    return /^[\d.]+s?$/.test(reply);
}

/**
 * tell whether a reply means that Tello accepted and executed the command
 * @param {string} command - Tello command
 * @param {string} message - reply from Tello
 * @returns {boolean}
 */
function isSuccessfulReply(command, message){
    const reply = message.trim();
    if(isQuery(command)){
        return !/^(error|out of range|unknown command)/i.test(reply);
    }
    return /^ok\b/i.test(reply);
}

/**
 * - WSRPacket:
 *  request / response packet
 * @typedef {object} WSRPacket
 * @property {number} msgID - auto increment number in the order received by repeater
 * @property {number} commID - sequential number that is assigned by client
 * @property {string} target - command target ([module]/client/tello/mesh)
 * @property {string} type - command type ([sync]/async/status/notify/broadcast)
 * @property {string} command - command string
 * @property {boolean} result - whether command execution was successful
 * @property {string} message - response message
 * @property {boolean} [replied] - whether Tello replied to a Tello command, even with an error
 */
let packet = null;
/**
 * @classdesc
 * - Portal class:
 *  a porting socket information and instance that communicate with WSR
 */
class Portal{
    /**
     * - WSRPortal:
     *  protocol description that a WSRDevice will communicate through
     *                            commSock            portSock
     * - Master(e.g. jtBrickTiles) ---upstream---> WSR ---upstream---> Device
     * - Master(e.g. jtBrickTiles) <-downstream--- WSR <-downstream--- Device
     * @typedef {object} WSRPortal
     * @property {string} name - the unique ID of this portal
     * @property {string} L12 - Layer1/2 type; ethernet/wlan/wlan_sta/bt/bt_pan/ble/serial/hardcode
     * @property {string} L34 - Layer3/4 type; tcp/udp/ipc/ble/serial/hardcode
     * @property {string} L567 - Layer5/6/7 type; binary/text/http/websock
     * @property {string} host - device hostname/IP address/COM port/
     * @property {string} mac - device MAC address/BD_ADDR
     */
    /**
     * @constructor
     * @param {WSRPortal} args - WSRPortal argument
     */
    constructor(args){
        /** @member {WSRPortal.tcp} tcp - TCP port number (not implemented yet) */
        this.tcp = null;
        if(args.tcp){
            this.tcp = args.tcp;
        }
        /** @member {WSRPortal.udp} udp - UDP port number */
        this.udp = null;
        if(args.udp){
            this.udp = args.udp;
        }
        /** @member {WSRPortal.ipc} ipc - IPC port number (not implemented yet) */
        this.ipc = null;
        if(args.ipc){
            this.ipc = args.ipc;
        }
        /** @member {WSRPortal.http} http - HTTP 'host.domain:port/dir' string (not implemented yet) */
        this.http = null;
        if(args.http){
            this.http = args.http;
        }
        /** @member {WSRPortal.websock} websock - WebSocket 'host.domain:port/dir' string (not implemented yet) */
        this.websock = null;
        if(args.websock){
            this.websock = args.websock;
        }
    }
}

/**
 * @classdesc
 * - Device class:
 *  a device information and instance that connect to WSR
 */
class Device{
    /**
     * - WSRDevice:
     *  a device information and instance that connect to WSR
     * @typedef {object} WSRDevice
     * @property {string} name - device name 
     * @property {string|null} ssid - own SSID
     * @property {string|null} mac - MAC address
     * @property {string|null} ip - IP address
     * @property {Portal} port - port number that which port is command port of target device
     * @property {Portal} via - port number that which port is command port of WSR device instance
     * @property {Portal[]} downstream - port number that which ports are downstream port from target device
     * @property {Portal[]} upstream - port number that which ports are upstream port from target device
     */
    /**
     * @constructor
     * @param {WSRDevice} args - WSRDevice argument
     */
    constructor(args){
        /** @member {WSRDevice.name} name - device name*/
        this.name = 'D2D555';
        if(args.name){
            this.name = args.name;
        }
        /** @member {WSRDevice.ssid} ssid - own SSID */
        this.ssid = 'TELLO-D2D555';
        if(args.ssid){
            this.ssid = args.ssid;
        }
        /** @member {WSRDevice.mac} mac - MAC address */
        this.mac = '60:60:1f:d2:d5:55';
        if(args.mac){
            this.mac = args.mac;
        }
        /** @member {string} ip - IP address */
        this.ip = ''; //192.168.10.1
        if(args.ip){
            this.ip = args.ip;
        }
        /** @member {Portal} port - port number that which port is command port of target device */
        this.port = new Portal({ udp: 8889 });
        if(args.port){
            this.port = args.port;
        }
        /** @member {Portal} via - port number that which port is command port of WSR device instance */
        this.via = new Portal({ udp: 0 });
        if(args.via){
            this.via = args.via;
        }
        /** @member {Portal[]} downstream - port number that which ports are downstream port from target device */
        this.downstream = [new Portal({'udp':8890}), new Portal({'udp':11111})];
        if(args.downstream){
            this.downstream = args.downstream;
        }
        /** @member {Portal[]} upstream - port number that which ports are upstream port from target device */
        this.upstream = [];
        if(args.upstream){
            this.upstream = args.upstream;
        }
    }
}

class jtWebSockRepeater{
    constructor(args){
        this._devices = [{
            'name': 'D2D555',
            'ssid': 'TELLO-D2D555',
            'mac': 'D2D555',
            'ip': '',   // 192.168.10.1
            'port': {'udp':8889},
            'via': {'udp':8889},
            'downstream': [{'udp':8890}, {'udp':11111}]
        }];
        if(args.devices){
            this._devices = args.devices;
        }

        this._device = { 'name': null };

        /** Electron app object
         *  @type {object} _app */
        this._app = null;
        if(args.app && typeof args.app === 'object'){
            this._app = args.app;
        }

        this._wifi = new wifi(this._app.getAppPath());

        /** WebSocket up/downstream port
         *  @type {number} _portComm */
        this._portComm = 8888;
        if(args.portComm){
            this._portComm = args.portComm;
        }

        /** Tello status downstream port
         *  @type {number} _portStatus */
        this._portStatus = 8890;
        if(args.portStatus){
            this._portStatus = args.portStatus;
        }

        this._msgIDCount = 0;
        this._requestQue = [];
        this._responseQue = [];

        this._commServ = null;

        this._watchdogTerminater = false;

        /** the latest command sequencer
         *  @type {number} _sequencerID */
        this._sequencerID = 0;

        /** request which the sequencer is executing
         *  @type {?WSRPacket} _executing */
        this._executing = null;

        this._mesh = {};
        this._mesh.sock = null;
        this._mesh.input = [];
        this._mesh.connected = false;

        this._useInfraAP = false;
        this._streamViewer = null;
        this._connecting = false;
        this._deviceCleanup = Promise.resolve(true);

        /** Bluetooth LE host supervisor (jtDevBLEHost); micro:bit commands fail without it
         *  @type {?object} _ble */
        this._ble = args.ble || null;
        /** latest notification of each micro:bit characteristic as hex
         *  @type {Map<string, string>} _microbitNotified */
        this._microbitNotified = new Map();
        /** failures of micro:bit commands already logged since the connection last changed: a project
         *  may read a characteristic of a service that the program does not start every frame
         *  @type {Set<string>} _microbitFailures */
        this._microbitFailures = new Set();
        /** lines of the jtBrickTiles micro:bit (UART) program: the partial line, the requests waiting
         *  for their replies by ID, the queued events and the write in progress */
        this._uart = {text: '', waiting: new Map(), events: [], nextID: 1, writing: Promise.resolve(),
            received: 0, probing: false, generation: 0};
        /** how long a UART reply is awaited, when a read makes s3h check that the micro:bit still sends,
         *  and how long the check waits (ms) */
        this._uartTimeouts = {reply: UART_TIMEOUT, stall: UART_STALL_AFTER, probe: UART_PROBE_TIMEOUT};
        /** while a micro:bit that stopped sending is reconnected: its name and the reconnection, which
         *  the client does not see as a disconnect
         *  @type {?{name: string, done: Promise}} _uartReconnecting */
        this._uartReconnecting = null;
        if(this._ble){
            this._ble.on('notification', message => {
                if(message.characteristic === 'uartTx'){
                    this._receiveUart(message.hex);
                }else if(QUEUED_NOTIFICATIONS.includes(message.characteristic)){
                    // Events must not be lost between polls: keep the latest ones in order.
                    const queued = (this._microbitNotified.get(message.characteristic) || '') + message.hex;
                    this._microbitNotified.set(message.characteristic, queued.slice(-MAX_QUEUED_HEX));
                }else{
                    this._microbitNotified.set(message.characteristic, message.hex);
                }
            });
            this._ble.on('disconnected', message => {
                this.log('micro:bit disconnected:', message.name, message.reason);
                this._microbitNotified.clear();
                this._microbitFailures.clear();
                this._resetUart(new Error(message.reason || 'micro:bit disconnected.'));
            });
        }

        this._wifi.event.on('disconnected', (fromDevice, ssid) => {
            // also emitted when a connection to Tello leaves the previous network
            this.log('WiFi left the network:', ssid || '(unknown)');
            this._deviceCleanup = this._closeDeviceConnection().then(async success => {
                if(fromDevice && this._useInfraAP && !this._connecting && !this._watchdogTerminater &&
                    !this._wifi.connectionState.connected){
                    await this._wifi.connectToInfraAP();
                }
                return success;
            }).catch(error => {
                this.log('WiFi disconnect cleanup failed:', error);
                return false;
            });
        });
    }

    addDeviceInfo(device, overWrite = false){
        const target = this._devices.find( value => (value.name == device.name));

        if(!target || overWrite){
            if(overWrite){
                this.log('addDeviceInfo: over write');
                this.removeDeviceInfo(device.name);
            }
            this.log('addDeviceInfo: new device');
            this._devices.push(device);
            this._device = this._devices[this._devices.length-1];
        }else{
            this.log('addDeviceInfo: already exists');
            this._device = target;
        }
    }

    removeDeviceInfo(name){
        if(this._device && this._device.name == name){
            this._device = { 'name': null };
        }
        // remove from the end, so that removing one does not skip the next
        const before = this._devices.length;
        for(let i = this._devices.length - 1; i >= 0; i--){
            if(this._devices[i].name === name){
                this._devices.splice(i, 1);
            }
        }
        return this._devices.length !== before;
    }

    async init(){
        let count = 0;
        let result = true;

        // init WebSocket upstream server
        try{
            this._commServ = new ws.Server({
                host: COMM_HOST,
                port: this._portComm,
                verifyClient: ({req}) => {
                    const accepted = isLocalOrigin(req.headers.origin);
                    if(!accepted){
                        this.log('commServ rejected a client from', req.headers.origin);
                    }
                    return accepted;
                }
            });
            this._commServ.readyState = ws.CLOSED;
            this._commServ.on('connection', (sock) => {
                this.log('commServ accept client');
                this._commServ.connected = true;
                this._commServ.sock = sock;

                sock.on('message', (message, isBinary) => {
                    if(isBinary){
                        this.log('commSock ignored binary message');
                        return;
                    }
                    const temp = message.toString('utf8').split(':');
                    let command = temp[3];
                    let counter = 4;
                    while((temp.length)>counter){
                        command = command + ':' + temp[counter++]
                    }
                    const request = {
                        'msgID': this._msgIDCount++,
                        'commID': temp[0],
                        'target': temp[1],
                        'type': temp[2],
                        'command': command,
                        'result': false,
                        'message': 'not execute yet',
                        'sock': sock
                    };
                    if(this._isBusyFor(request)){
                        this._rejectBusy(request);
                    // micro:bit commands bypass the sequencer so that slow Bluetooth operations
                    // never delay Tello commands. Mesh messages, sent whenever a variable changes,
                    // and Tello states received already bypass it as well.
                    }else if(request.type != 'async' && request.type != 'broadcast' && request.type != 'status' &&
                        request.target != 'microbit' && request.target != 'mesh'){
                        this.log('commSock accept a sequential command:', request.target, request.type, maskSecrets(request.command));
                        this._requestQue.push(request);
                    }else{
                        if(!this.isQuietRequest(request)){
                            this.log('commSock accept an immediate command:', request.target, request.type, maskSecrets(request.command));
                        }
                        this.handleCommands(request).catch(error => {
                            this.log('immediate command failed:', maskSecrets(request.command), error);
                        });
                    }
                });
                sock.on('close', () => {
                    this.log('commsock connection close');
                    const remaining = [...this._commServ.clients].filter(client => client.readyState === ws.OPEN);
                    this._commServ.connected = remaining.length > 0;
                    if(this._commServ.sock === sock){
                        this._commServ.sock = remaining.at(-1) || null;
                    }
                    if(!this._commServ.connected){
                        this._deviceCleanup = this._closeDeviceConnection();
                        this._disconnectMicrobit();
                    }
                });
            });
            this._commServ.on('listening', () => {
                this._commServ.readyState = ws.OPEN;
                this.log('commServ is listening at WebSocket', this._portComm);
                this.start();
            });
            this._commServ.on('close', () => {
                this._commServ.readyState = ws.CLOSING;
                this._commServ.connected = false;
                this._disconnectMicrobit();
                this.log('commServ is closing');
                this.handleCommands({
                    'msgID': this._msgIDCount++,
                    'commID': -5963,
                    'target': 'module',
                    'type': 'broadcast',
                    'command': 'terminate',
                    'result': false,
                    'message': 'not execute yet'
                });
                this._stopped = this.stop();
            });
        }catch(e){
            this.log('create commServ failed at WebSocket', this._portComm);
            result = false;
            this.log(e);
        }

        const success = await sleep.wait(5000, 10, async () =>{
            return (this._commServ.readyState === ws.OPEN);
        })
        if(!success){
            this.log('create commServ failed at WebSocket', this._portComm);
            result = false;
        }

        return result;
    }

    get requestQue(){
        return this._requestQue
    }

    get request(){
        let result = null;
        if(this._requestQue.length){
            result = this._requestQue.shift();
        }
        return result;
    }

    /**
     * wait until a request is queued
     * @param {number} [id] - sequencer that waits; default: the latest one
     * @returns {Promise<boolean>} - false if the sequencer must stop
     */
    async waitRequest(id = this._sequencerID){
        const ready = await sleep.wait(0, 1, async () => {
            return id === this._sequencerID && this._requestQue.length;
        }, async () => {
            return this._watchdogTerminater || id !== this._sequencerID;
        });
        return ready && id === this._sequencerID;
    }

    /**
     * tell whether a Tello command must be rejected because another request is not finished
     *  - a command never waits for another one, so that Tello does not move unexpectedly later
     *  - the exceptions are `land`, which is always safe, and waiting for a short check of the state
     * @param {WSRPacket} request
     * @returns {boolean}
     */
    _isBusyFor(request){
        if(request.target !== 'tello' || request.type !== 'sync'){
            return false;
        }
        const pending = [this._executing, ...this._requestQue].filter(Boolean);
        if(request.command === 'land'){
            return pending.some(item => item.target === 'tello' && item.command === 'land');
        }
        if(isQuery(request.command)){
            return pending.length > 0;
        }
        return pending.some(item => !(item.target === 'tello' && isQuery(item.command)) &&
            !(item.target === 'module' && item.command === 'isAlive'));
    }

    /**
     * reject a Tello command because another request is not finished
     * @param {WSRPacket} request
     */
    _rejectBusy(request){
        // A monitor on the stage repeats a query many times a second.
        if(!isQuery(request.command)){
            this.log('request rejected, another one is not finished:', maskSecrets(request.command));
        }
        this.sendResponse({
            ...request, result: false, replied: false, message: '実行中のため受け付けられません'
        });
    }

    /**
     * mark a request as finished
     * @param {WSRPacket} request
     */
    _finishExecuting(request){
        if(this._executing === request){
            this._executing = null;
        }
    }

    /**
     * reject all requests in requestQue
     */
    async rejectRequests(){
        let response = {};
        while(this._requestQue.length){
            response = this.request;
            response.result = false;
            response.message = 'command rejected';
            const sender = await this.sendResponse(response);
            this.log('request rejected:', sender);
        }
        return true;
    }

    /**
     * send response to client
     * @param {WSRPacket} request
     * @returns {string} - JSON stringified response
     */
    async sendResponse(response){
        const sender = JSON.stringify({
            'commID': parseInt(response.commID),
            'result': response.result,
            'message': response.message,
            'replied': response.replied
        });
        if(response.sock){
            if(response.sock.readyState === ws.OPEN){
                response.sock.send(sender, error => {
                    if(error){
                        this.log('helper response send failed:', response.commID, error);
                    }
                });
            }else{
                this.log('helper response discarded: requesting client disconnected:', response.commID);
            }
        }
        return sender;
    }

    /**
     * command handler
     * @param {WSRPacket} request
     */
    async handleCommands(request){
        // Polling requests, sensor reads and Mesh messages repeat many times a second and would
        // flood the log; a failed micro:bit command is still logged by execMicrobitCommand.
        const quiet = this.isQuietRequest(request);
        if(!quiet){
            this.log('handleCommand:', maskSecrets(request.command));
        }
        let response = request;
        // command for client
        if(request.target == 'client'){
            response.commID = 0;
            response.type = 'notify'
        // command for tello
        }else if(request.target == 'tello'){
            // Tello (SDK 1.3) replies `unknown command` only after a while, and a `stop` sent at once
            // would be reported as sent; refuse the SDK 2.0 and later commands before sending them,
            // once `sdk?` after `command` has told that Tello has only SDK 1.3.
            if(request.type != 'status' && needsSdk2(request.command) &&
                    this._device && this._device.sdk1 === true){
                response.result = false;
                response.replied = false;
                response.message =
                    'this Tello does not support the command (Tello EDU and RoboMaster TT only)';
            }else if(request.type == 'async'){
                response = await this.sendCommandAsync(request);
            }else if(request.type == 'status'){
                response = await this.respondStatusCommand(request);
            }else{
                response = await this.sendCommand(request);
                if(request.command === 'command' && response.result){
                    await this._readSdkVersion();
                }
            }
        // command for Mesh
        } else if(request.target == 'mesh'){
            response = await this.execMeshCommand(request);
        // command for micro:bit
        } else if(request.target == 'microbit'){
            response = await this.execMicrobitCommand(request);
        } else {
            response = await this.execModuleCommand(request);
        }
        // The client may send the next command as soon as it receives the response.
        this._finishExecuting(request);
        const sender = await this.sendResponse(response);
        if(!quiet){
            this.log('request finish:', sender);
        }
    }

    /**
     * tell whether a request is repeated and is not logged: Tello states, micro:bit notifications,
     * status and reads, and the Mesh messages (`sensor-update` and `broadcast`) sent on every change
     * @param {WSRPacket} request
     * @returns {boolean}
     */
    isQuietRequest(request){
        if(request.target == 'mesh'){
            return !['start', 'connect', 'terminate'].includes(request.command.split(' ')[0]);
        }
        return request.type == 'status' || request.target == 'microbit' &&
            (request.command == 'status' || request.command.startsWith('notified ') ||
                request.command.startsWith('read ') || request.command.startsWith('uartread ') ||
                request.command == 'uartevents');
    }

    /**
     * start command sequencer (for not 'async' or not 'broadcast' type commands)
     */
    async start(){
        this._watchdogTerminater = false;
        // Only the latest sequencer may run: a restart can be requested by a command that the
        // previous one is executing, and two of them would send commands at the same time.
        const id = ++this._sequencerID;
        while(await this.waitRequest(id)){
            const request = this.request;
            if(request){
                if(request.sock.readyState === ws.OPEN){
                    this._executing = request;
                    try{
                        await this.handleCommands(request);
                    }finally{
                        this._finishExecuting(request);
                    }
                }else{
                    this.log('request discarded: requesting client disconnected:', request.commID);
                }
            }
        }
    }

    /**
     * restart command sequencer
     */
    async restart(){
        this._watchdogTerminater = true;
        await this.rejectRequests();
        await sleep(500);
        this.start();
    }

    /** 
     * stop command sequencer and leave the device Wi-Fi network
     * @param {string} [ssid] - device network to leave, default: the one connected by s3h
     */
    async stop(ssid){
        await this.rejectRequests();
        this._watchdogTerminater = true;
        await this._deviceCleanup;
        await this._closeDeviceConnection();
        await this._wifi.leaveDevice(ssid);
        this.log('all sockets are disconnected.');
    }

    /**
     * close the WebSocket server
     * @returns {Promise} - resolved when the cleanup is finished
     */
    close(){
        if(!this._closing){
            this._closing = new Promise(resolve => this._commServ.close(resolve))
                .then(() => this._stopped);
            for(const client of this._commServ.clients){
                client.terminate();
            }
        }
        return this._closing;
    }

    async startStreamViewer(){
        if(this._streamViewer){
            return;
        }
        const executable = path.join(this._app.getAppPath(), 'asset', 'ffplay.exe');
        fs.accessSync(executable, fs.constants.F_OK);
        const invoker = new jtShell(65001, 'utf8');
        const viewer = invoker.spawn(executable, [
            '-nostats', '-probesize', '32', '-i', 'udp://0.0.0.0:11111',
            '-framerate', '30'
        ]);
        this._streamViewer = viewer;
        for(const name of ['stdout', 'stderr']){
            viewer[name].on('data', data => this.log('ffplay ' + name + ':', data.toString()));
        }
        viewer.process.on('error', error => this.log('ffplay process error:', error));
        viewer.closed = new Promise(resolve => {
            viewer.process.once('close', (code, signal) => {
                if(this._streamViewer === viewer){
                    this._streamViewer = null;
                }
                if(!viewer.stopping && code !== 0){
                    this.log('ffplay failed:', 'exit code', code, 'signal', signal);
                }
                resolve();
            });
        });
        await new Promise((resolve, reject) => {
            viewer.process.once('spawn', resolve);
            viewer.process.once('error', reject);
        });
        this.log(executable + ' was started as Stream Viewer');
    }

    async stopStreamViewer(){
        const viewer = this._streamViewer;
        if(!viewer){
            return;
        }
        if(viewer.process.exitCode != null || viewer.process.signalCode != null){
            await viewer.closed;
            return;
        }
        viewer.stopping = true;
        if(process.platform === 'win32'){
            // jtShell starts cmd.exe; stop its owned ffplay child as well.
            const result = await new jtShell(65001, 'utf8').execPromise(
                'taskkill /PID ' + viewer.process.pid + ' /T /F'
            );
            if(result.error && this._streamViewer === viewer){
                viewer.stopping = false;
                this.log('ffplay stop failed:', result.stderr, result.stdout);
                throw result.error;
            }
        }else if(!viewer.process.kill()){
            viewer.stopping = false;
            throw new Error('Could not stop ffplay process ' + viewer.process.pid);
        }
        await viewer.closed;
    }

    async sendCommand(req){
        let response = req;
        response.result = false;
        response.replied = false;
        const device = this._device;
        if(!device.socket){
            response.message = 'device is not connected';
            return response;
        }
        const message = Buffer.from(req.command);
        this.log('send to device:', maskSecrets(req.command));
        try{
            const socket = device.socket;
            this._discardReplies(socket);
            socket.sentAt = Date.now();
            await socket.send(message, 0, message.length,
                device.port.udp, device.ip,
                function(err){
                    if(err){
                        throw err;
                    }
                }
            );
            response.message = await this._receiveReply(req.command, socket);
            if(response.message === false){
                response.message = socket.ready === false ?
                    'device is disconnected' : 'recv from device: response timeout';
            }else{
                response.replied = true;
                this.log('recv from device:', response.message);
                const success = isSuccessfulReply(req.command, response.message);
                if(success && req.command === 'streamon'){
                    await this.startStreamViewer();
                } else if(success && req.command === 'streamoff'){
                    await this.stopStreamViewer();
                }
                response.result = success;
                if(!success){
                    await sleep(req.command === 'land' ? LAND_ERROR_SETTLE_TIME : ERROR_SETTLE_TIME);
                    this._discardReplies(socket);
                }
            }
        }catch(e){
            this.log('device command send error:', e);
            response.result = false;
            response.message = 'device command send error';
            if(req.command === 'streamon' || req.command === 'streamoff'){
                response.message = 'Stream Viewer failed: ' + e.message;
            }
        }
        return response;
    }

    /**
     * discard replies that no command is waiting for
     *  - otherwise the next commands would receive them one after another
     * @param {object} socket - device command socket
     */
    _discardReplies(socket){
        while(socket && socket.responseQue && socket.responseQue.length){
            this.log('discard an unexpected device reply:', socket.responseQue.shift());
        }
    }

    /**
     * wait for the reply to a command, skipping replies that cannot belong to it
     * @param {string} command - Tello command
     * @param {object} socket - device command socket
     * @returns {Promise<string|boolean>} - reply, or false on timeout
     */
    async _receiveReply(command, socket){
        const deadline = Date.now() + replyTimeout(command);
        let message = await this.popResponse(socket, deadline - Date.now());
        while(message !== false && isUnrelatedReply(command, message)){
            this.log('discard an unrelated device reply:', message);
            message = await this.popResponse(socket, deadline - Date.now());
        }
        return message;
    }

    /**
     * ask Tello for its SDK version after it entered the command mode, and keep whether it has
     * only SDK 1.3; it is not known if Tello does not reply
     */
    async _readSdkVersion(){
        const device = this._device;
        const reply = await this.sendCommand({command: 'sdk?'});
        device.sdk1 = reply.replied ? isSdk1Reply(reply.message) : undefined;
        this.log('Tello SDK version:', reply.replied ? reply.message.trim() : 'unknown');
    }

    async sendCommandAsync(req){
        let response = req;
        const device = this._device;
        if(!device.socket){
            response.result = false;
            response.message = 'device is not connected';
            return response;
        }
        const message = Buffer.from(req.command);
        this.log('send to device as async:', maskSecrets(req.command));
        try{
            await device.socket.send(message, 0, message.length,
                device.port.udp, device.ip,
                function(err){
                    if(err){
                        throw err;
                    }
                }
            );
            response.result = true;
            response.message = 'sent as async'
        }catch(e){
            this.log('device command send error');
            response.result = false;
            response.message = 'device command send error';
        }
        return response;
    }

    async respondStatusCommand(req){
        let response = req;
        const device = this._device;
        if(!device.status){
            response.result = false;
            response.message = 'device is not connected';
            return response;
        }
        const param = Buffer.from(req.command);
        if(device.status.status[param] !== undefined){
            response.result = true;
            response.message = device.status.status[param];
        }else{
            response.result = false;
            response.message = 'not available';
        }
        return response;
    }

    async execModuleCommand(req){
        let response = req;
        response.result = false;
        response.message = 'not understand';

        const commands = req.command.split(' ');
        const command = commands[0];

        if(command == 'terminate'){
            response.result = true;
            response.message = 'OK';
        }else if(command == 'connect'){
            this.log('execModuleCommand: connect invoked');
            if(commands.length>1){
                response = await this.connect(response, commands[1]);
            }else{
                response = await this.connect(response);
            }
        }else if(command == 'reset'){
            this.log('execModuleCommand: reset invoked');
            await this.restart();
            this._discardReplies(this._device.socket);
            response.result = false;
            response.message = 'done'
            this.log('execModuleCommand: reset done');
        }else if(command == 'popResponse'){
            this.log('execModuleCommand: pop response');
            response.result = true;
            response.message = await this.popResponse(this._device.socket);
            if(response.message === false){
                response.result = false;
                response.message = 'recv from device: response timeout'
            }
        }else if(command == 'addDevice'){
            this.log('addDevice invoke');
            const json = req.command.slice(10);
            this.log(json);
            this.addDeviceInfo(JSON.parse(json));

            response.result = true;
            response.message = 'OK';
        }else if(command == 'disconnect'){
            response.result = true;
            response.message = 'not connected';
            try{
                if(this._wifi.connectionState.connected && 
                this._wifi.connectionState.network.ssid === this._device.ssid){
                    await this.stop(this._device.ssid);
                    await this.restart();
                    response.message = 'disconnected';
                }
            }catch(e){}
        }else if(command == 'isAlive'){
            // Only report the state: closing the connection here could lose control of a flying Tello.
            // A lost connection is closed by the Wi-Fi and host watchdogs.
            response.result = false;
            response.message = 'disconnected';
            try{
                await this._wifi.refreshIfaceState();
                await this._deviceCleanup;
                let alive = false;
                for(let i = 0; i < ALIVE_PING_TRIES && !alive && this._isDeviceConnected(); i++){
                    const ping = await new NetUtil().ping(this._device.ip);
                    alive = Boolean(ping && ping.alive);
                }
                if(alive){
                    await this._wifi.refreshIfaceState();
                    if(this._isDeviceConnected()){
                        response.result = true;
                        response.message = 'connected';
                    }
                }
            }catch(e){
                this.log('isAlive failed:', e);
            }
        }
        return response;
    }

    /**
     * collect the lines sent by the micro:bit (UART) program: "<ID> <reply>" answers a request
     * and "!<event>" is queued for the client
     * @param {string} hex
     */
    _receiveUart(hex){
        const uart = this._uart;
        uart.received = Date.now();
        uart.text += Buffer.from(hex, 'hex').toString('latin1');
        const lines = uart.text.split('\n');
        uart.text = lines.pop();
        for(const raw of lines){
            const line = raw.replace(/\r$/, '');
            if(line.startsWith('!')){
                uart.events.push(line.slice(1));
                if(uart.events.length > MAX_UART_EVENTS) uart.events.shift();
                continue;
            }
            const space = line.indexOf(' ');
            const id = space < 0 ? line : line.slice(0, space);
            const waiter = uart.waiting.get(id);
            if(waiter) waiter.resolve(space < 0 ? '' : line.slice(space + 1));
        }
    }

    /**
     * fail the requests waiting for the micro:bit (UART) program and forget its lines
     * @param {Error} error
     */
    _resetUart(error){
        const uart = this._uart;
        for(const waiter of [...uart.waiting.values()]) waiter.reject(error);
        uart.waiting.clear();
        uart.text = '';
        uart.events = [];
        uart.generation++;
    }

    /**
     * a sensor read has waited long: unless something came from the micro:bit meanwhile, ask it for
     * its version, and reconnect it when that is not answered either
     */
    async _checkUartStall(){
        const uart = this._uart;
        if(uart.probing || Date.now() - uart.received < this._uartTimeouts.stall) return;
        uart.probing = true;
        const generation = uart.generation;
        let stalled = false;
        try{
            await this._uartRequest('hi', {timeout: this._uartTimeouts.probe});
        }catch(error){
            // Only an unanswered check on the same connection means that the micro:bit stopped sending.
            stalled = error.unanswered === true && generation === uart.generation;
        }finally{
            uart.probing = false;
        }
        if(stalled) await this._reconnectStalledUart();
    }

    /**
     * reconnect a micro:bit that stopped sending over UART: a disconnect starts its sending again;
     * the commands waiting for their replies fail
     */
    async _reconnectStalledUart(){
        const name = this._ble.connectedName;
        if(!name || this._uartReconnecting) return;
        this.log('micro:bit (UART) stopped sending; reconnecting:', name);
        this._microbitNotified.clear();
        this._microbitFailures.clear();
        this._resetUart(new Error('micro:bit (UART) stopped sending and was reconnected.'));
        const done = (async () => {
            try{
                await this._ble.disconnect();
                await this._ble.connect(name);
                this.log('micro:bit (UART) reconnected:', name);
            }catch(error){
                this.log('micro:bit (UART) reconnect failed:', error.message);
            }
        })();
        this._uartReconnecting = {name, done};
        try{
            await done;
        }finally{
            this._uartReconnecting = null;
        }
    }

    /**
     * send one command line to the micro:bit (UART) program and wait for its reply;
     * lines are written one after another in 20-byte pieces so that they never mix
     * @param {string} body command and arguments, without the ID
     * @param {object} [options]
     * @param {boolean} [options.read] a sensor read, which answers at once: one waiting long makes s3h
     *  check that the micro:bit still sends
     * @param {number} [options.timeout] how long the reply is awaited (ms)
     * @returns {Promise<string>} the reply; a reply starting with '?' is an error
     */
    async _uartRequest(body, {read = false, timeout = this._uartTimeouts.reply} = {}){
        if(!body || /[\r\n]/.test(body)) throw new Error('A UART command must be one line.');
        const uart = this._uart;
        const id = String(uart.nextID);
        const data = Buffer.from(`${id} ${body}\n`, 'latin1');
        if(data.length > MAX_UART_LINE){
            throw new Error(`A UART command must fit in ${MAX_UART_LINE} bytes with its number: ${body}`);
        }
        uart.nextID = uart.nextID >= 9999 ? 1 : uart.nextID + 1;
        const reply = new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                uart.waiting.delete(id);
                clearTimeout(stall);
                const error = new Error(`micro:bit (UART) did not reply: ${body}`);
                error.unanswered = true;
                reject(error);
            }, timeout);
            const stall = read ? setTimeout(() => {
                this._checkUartStall().catch(error => this.log('micro:bit (UART) check failed:', error.message));
            }, this._uartTimeouts.stall) : null;
            const done = action => value => {
                clearTimeout(timer);
                clearTimeout(stall);
                uart.waiting.delete(id);
                action(value);
            };
            uart.waiting.set(id, {resolve: done(resolve), reject: done(reject)});
        });
        const write = uart.writing.then(async () => {
            // A line that failed while it waited, such as on a disconnect, must not reach the next connection.
            if(!uart.waiting.has(id)) return;
            for(let offset = 0; offset < data.length; offset += UART_CHUNK){
                await this._ble.write('uartRx', data.subarray(offset, offset + UART_CHUNK).toString('hex'));
            }
        });
        // Wait for the reply alone, so that a disconnect during the write fails the command at once.
        uart.writing = write.catch(error => {
            const waiter = uart.waiting.get(id);
            if(waiter) waiter.reject(error);
        });
        const value = await reply;
        if(value.startsWith('?')) throw new Error(value.slice(1) || 'micro:bit (UART) refused the command.');
        return value;
    }

    /**
     * micro:bit commands; GATT values are relayed as hex strings and decoded by the client
     * - scan [seconds]                -> JSON array of advertisement names
     * - connect <advertisement name>  -> JSON {name, subscribed}
     * - disconnect                    -> 'disconnected' / 'not connected'
     * - status                        -> JSON {connected, name, host}
     * - read <characteristic>         -> hex
     * - write <characteristic> <hex>  -> 'OK'
     * - notified <characteristic>     -> latest notification as hex, or '' if none yet;
     *                                    for microbitEvent, every event queued since the last
     *                                    request (4 bytes each), which are then cleared
     * - forget <characteristic>       -> clears the cached notification ('OK')
     * - uart <command>                -> reply of the jtBrickTiles micro:bit (UART) program
     * - uartread <command>            -> the same, not logged (for repeated sensor reads)
     * - uartevents                    -> JSON array of the program's events since the last request
     * @param {WSRPacket} req
     */
    async execMicrobitCommand(req){
        let response = req;
        response.result = false;
        response.message = 'not understand';
        if(!this._ble){
            response.message = 'micro:bit is not available on this s3h.';
            return response;
        }

        // Split only the verb: an advertisement name contains spaces.
        const line = req.command.trim();
        const space = line.indexOf(' ');
        const command = space < 0 ? line : line.slice(0, space);
        const argument = space < 0 ? '' : line.slice(space + 1).trim();

        try{
            // A command waits for the reconnection of a micro:bit that stopped sending instead of failing;
            // the status and the queued events and notifications are answered at once.
            if(this._uartReconnecting && !['status', 'uartevents', 'notified', 'forget'].includes(command)){
                await this._uartReconnecting.done;
            }
            if(command == 'scan'){
                const result = await this._ble.scan(argument ? Number(argument) : 5);
                response.result = true;
                response.message = JSON.stringify(result.names);
            }else if(command == 'connect'){
                this._microbitNotified.clear();
                this._microbitFailures.clear();
                this._resetUart(new Error('micro:bit reconnected.'));
                const result = await this._ble.connect(argument);
                response.result = true;
                response.message = JSON.stringify(result);
            }else if(command == 'disconnect'){
                const result = await this._ble.disconnect();
                this._microbitNotified.clear();
                this._microbitFailures.clear();
                this._resetUart(new Error('micro:bit is not connected.'));
                response.result = true;
                response.message = result.disconnected ? 'disconnected' : 'not connected';
            }else if(command == 'status'){
                response.result = true;
                // A reconnection after the micro:bit stopped sending is not a disconnect for the client.
                const reconnecting = this._uartReconnecting;
                response.message = JSON.stringify({
                    connected: Boolean(this._ble.connectedName || reconnecting),
                    name: this._ble.connectedName || (reconnecting && reconnecting.name),
                    host: this._ble.running
                });
            }else if(command == 'read'){
                const result = await this._ble.read(argument);
                response.result = true;
                response.message = result.hex;
            }else if(command == 'write'){
                const [characteristic, hex = ''] = argument.split(/\s+/);
                await this._ble.write(characteristic, hex);
                response.result = true;
                response.message = 'OK';
            }else if(command == 'notified'){
                response.result = true;
                response.message = this._microbitNotified.get(argument) || '';
                if(QUEUED_NOTIFICATIONS.includes(argument)) this._microbitNotified.delete(argument);
            }else if(command == 'uart' || command == 'uartread'){
                response.message = await this._uartRequest(argument, {read: command == 'uartread'});
                response.result = true;
            }else if(command == 'uartevents'){
                response.result = true;
                response.message = JSON.stringify(this._uart.events);
                this._uart.events = [];
            }else if(command == 'forget'){
                // Lets a client tell a new notification from an identical earlier one.
                this._microbitNotified.delete(argument);
                response.result = true;
                response.message = 'OK';
            }
        }catch(e){
            // Log each failure once until the connection changes; the response still carries it.
            const failure = `${command}: ${e.message}`;
            if(!this._microbitFailures.has(failure)){
                this._microbitFailures.add(failure);
                this.log('micro:bit command failed:', command, e.message, '(not logged again until the connection changes)');
            }
            response.result = false;
            response.message = e.message;
        }
        return response;
    }

    /**
     * disconnect the micro:bit when no client remains; failures are only logged
     */
    _disconnectMicrobit(){
        if(!this._ble || !this._ble.connectedName){
            return;
        }
        this._ble.disconnect().catch(error => {
            this.log('micro:bit disconnect failed:', error.message);
        });
        this._microbitNotified.clear();
        this._microbitFailures.clear();
    }

    async execMeshCommand(req){
        let response = req;
        response.result = false;
        response.message = 'not understand';

        const commands = req.command.split(' ');
        const command = commands[0];

        if(command == 'terminate'){
            response = await this.disconnectFromMesh(response);
            if(meshServer.isRunning){
                await meshServer.stop();
            }
            /** @todo server? */
        }else if(command == 'start'){
            response.result = await meshServer.start();
            await this.connectToMesh(response);
            if(response.result){
                const ip = new NetUtil();
                const info = ip.getIP();
                console.log(info);
                console.log(ip);
                response.message = info.toString;
            }else{
                response.message = 'server already running';
            }
        }else if(command == 'connect'){
            this.log('execMeshCommand: connect invoked');
            if(commands.length>1){
                response = await this.connectToMesh(response, commands[1]);
            }else{
                response = await this.connectToMesh(response);
            }
        }else{
            const strbuf = Buffer.from(req.command);
            const buf = Buffer.allocUnsafe(strbuf.length + 4);
            buf.writeInt32BE(strbuf.length);
            buf.write(req.command, 4);
            // Mesh messages are not logged: a project may change variables every frame.
            if(this._mesh.connected){
                await this._mesh.sock.write(buf);
                response.result = true;
                response.message = 'Mesh message: ' + req.command;
            }else{
                response.message = 'Scratch MESH disconnected.';
            }
        }

        return response;
    }

    /**
     * Connect to Scratch MESH network
     * and define with Scratch Remote Sensors Protocol 
     */
    async connectToMesh(response, host = 'localhost'){
        this._mesh.sock = await net.createConnection( { host: host, port: 42001 } );
        //this._mesh.sock.setNoDelay();
        this._mesh.sock.on('connect', () => {
            this.log('connected to Scratch MESH host:', host);
            this._mesh.connected = true;
        });
        this._mesh.sock.on('close', () => {
            this.log('Scratch MESH connection closed.');
            this._mesh.connected = false;
        });
        this._mesh.sock.on('error', (err) => {
            this.log(err);
        });

        // Mesh recognizer: packets may be split or joined by TCP
        let inputBuffer = Buffer.alloc(0);
        this._mesh.sock.on('data', (data) => {
            const {messages, rest} = readMeshPackets(Buffer.concat([inputBuffer, data]));
            inputBuffer = rest;
            for(const message of messages){
                // message type: `broadcast` or `sensor-update`
                for(const mesh of parseMeshMessage(-1, message)){
                    // request to helper as Mesh message (commID:-1)
                    const sender = JSON.stringify({
                        'commID': -1,
                        'result': true,
                        'message': mesh.messageType,
                        'key': mesh.key,
                        'value': mesh.value
                    });
                    // every connected client receives Mesh, not only the last one
                    if(!this._watchdogTerminater){
                        for(const client of this._commServ.clients){
                            if(client.readyState !== ws.OPEN) continue;
                            try{
                                client.send(sender);
                            }catch(error){
                                this.log('Mesh notification send failed:', error);
                            }
                        }
                    }
                }
            }
        });
        response.result = true;
        response.message = 'ok'

        return response;
    }

    async disconnectFromMesh(response){
        console.log('mesh.disconnect', this._mesh.connected)
        if(this._mesh.connected){
            try{
                await this._mesh.sock.end();
                await sleep.wait(0, 100, async () => { return !this._mesh.connected; });
                await this._mesh.sock.destroy();
                response.result = true;
                response.message = 'ok'
            }catch(e){ this.log('disconnect from Mesh failed:', e); }
        }
        return response;
    }

    /**
     * tell whether the device network is in use and the device sockets are open
     *  - this does not check that the device replies
     * @returns {boolean}
     */
    _isDeviceConnected(){
        const state = this._wifi.connectionState;
        const device = this._device;
        return Boolean(state.connected && state.network.ssid === device.ssid && state.network.host &&
            device.socket && device.socket.ready && device.status && device.status.ready);
    }

    async _closeDeviceConnection(device = this._device){
        const sockets = [device.socket, device.status].filter(Boolean);
        device.socket = undefined;
        device.status = undefined;
        device.sdk1 = undefined;
        device.ip = '';
        const closing = sockets.map(socket => {
            socket.ready = false;
            return new Promise(resolve => {
                try{
                    socket.close(() => resolve(true));
                }catch(error){
                    if(error.code === 'ERR_SOCKET_DGRAM_NOT_RUNNING'){
                        this.log('device socket already closed');
                        resolve(true);
                    }else{
                        this.log('device socket close failed:', error);
                        resolve(false);
                    }
                }
            });
        });
        closing.push(this.stopStreamViewer().then(() => true, error => {
            this.log('device viewer cleanup failed:', error);
            return false;
        }));
        return (await Promise.all(closing)).every(Boolean);
    }

    async _bindDeviceSocket(socket, port, name){
        socket.ready = false;
        return new Promise(resolve => {
            let settled = false;
            const finish = success => {
                if(!settled){
                    settled = true;
                    clearTimeout(timer);
                    resolve(success);
                }
            };
            const timer = setTimeout(() => {
                this.log(name + ' socket bind timed out:', port);
                finish(false);
            }, 5000);
            socket.once('listening', () => {
                if(!settled){
                    const address = socket.address();
                    this.log(`${name} is listening at ${address.address}:${address.port}`);
                    socket.ready = true;
                    finish(true);
                }
            });
            socket.on('error', error => {
                socket.ready = false;
                this.log(name + ' socket error:', error);
                finish(false);
            });
            try{
                socket.bind(port);
            }catch(error){
                this.log(name + ' socket bind failed:', error);
                finish(false);
            }
        });
    }

    /**
     * return to the network used before a device, which a failed connection may have dropped
     */
    async _returnToInfraAP(){
        if(this._useInfraAP){
            await this._wifi.refreshIfaceState();
            await this._wifi.connectToInfraAP();
        }
    }

    async connect(response, deviceName = null){
        response.result = false;
        this._connecting = true;
        const startedAt = Date.now();
        const elapsed = () => `(+${Date.now() - startedAt} ms)`;
        try{
            let device = this._device;
            this.log('start connect sequence');
            await this._wifi.refreshIfaceState();
            // Return to another network later only if it is in use now or the device network still is.
            if(this._wifi.forgetUnusedInfraAP()){
                this._useInfraAP = false;
            }
            if(!(await this._deviceCleanup)){
                response.message = 'previous device connection cleanup failed';
                return response;
            }

            if(deviceName && deviceName != device.name){
                const nextDevice = this._devices.find(value => value.name == deviceName);
                if(!nextDevice){
                    response.message = 'device info: ' + deviceName + ' not found';
                    return response;
                }
                if(!(await this._closeDeviceConnection(device))){
                    response.message = 'previous device connection cleanup failed';
                    return response;
                }
                device = nextDevice;
                this._device = device;
                this.log('switch to new device info:');
            }else{
                this.log('reuse device info.');
            }

            // Confirm the target even when Windows or UDP sockets look connected.
            if(device.ssid != deviceName){
                // The device used last time can be connected to without a scan.
                let connectResult = null;
                let network = await this._wifi.recallDevice(device.ssid);
                if(network){
                    if(this._wifi.isConnectedToInfraAP()){
                        this._useInfraAP = true;
                    }
                    this.log('try to WiFi direct connect without a scan:', device.ssid, elapsed());
                    connectResult = await this._wifi.connect(network, '192.168.10.1');
                }
                // Scan unless the device network was reached; a device that does not reply then is not retried.
                if(!connectResult || (!connectResult.success &&
                    this._wifi.connectionState.network.ssid !== device.ssid)){
                    const tried = Boolean(connectResult);
                    const count = await this._wifi.init(false, device.ssid);
                    if(!count){
                        await this._closeDeviceConnection();
                        // tell a PC without a usable Wi-Fi adapter from one that found no network
                        const state = this._wifi.connectionState;
                        response.message = state.success ? 'no Wi-Fi network found'
                            : 'Wi-Fi is not available: ' + state.msg;
                        return response;
                    }
                    this.log('WiFi found ' + count + ' APs', elapsed());
                    if(this._wifi.isConnectedToInfraAP()){
                        this._useInfraAP = true;
                    }
                    this.log('try to WiFi direct connect:', device.ssid);
                    network = await this._wifi.lookup(device.ssid);
                    if(!network){
                        await this._closeDeviceConnection();
                        await this._returnToInfraAP();
                        response.message = 'WiFi direct connect: ' + device.ssid + ' not found';
                        return response;
                    }
                    // A device that was just turned off can still be found, so do not wait long again.
                    connectResult = await this._wifi.connect(network, '192.168.10.1', tried);
                }
                if(!(await this._deviceCleanup)){
                    response.message = 'previous device connection cleanup failed';
                    return response;
                }
                if(!connectResult.success){
                    await this._closeDeviceConnection();
                    await this._returnToInfraAP();
                    response.message = 'WiFi direct connect: ' + device.ssid + ' ' + connectResult.msg;
                    return response;
                }
                if(device.ip && device.ip !== this._wifi.connectionState.network.ip){
                    if(!(await this._closeDeviceConnection())){
                        response.message = 'previous device connection cleanup failed';
                        return response;
                    }
                }
                device.mac = this._wifi.connectionState.network.mac;
                device.ip = this._wifi.connectionState.network.ip;
                this.log('IP: ' + device.ip + ' -> ' + connectResult.msg);
            }

            if(device.socket && device.socket.ready && device.status && device.status.ready){
                this.log('device sockets are already established.');
                response.result = true;
                response.message = 'ok';
                return response;
            }
            const ip = device.ip;
            if(!(await this._closeDeviceConnection())){
                response.message = 'previous device connection cleanup failed';
                return response;
            }
            device.ip = ip;
            if(typeof device.via.udp === 'undefined'){
                response.message = 'device UDP port is undefined';
                this.log(response.message);
                return response;
            }
            const socket = dgram.createSocket('udp4');
            device.socket = socket;
            socket.responseQue = [];
            socket.on('message', msg => {
                // Binary data is no reply to a command: log it in hexadecimal and do not queue it.
                if(!isTextReply(msg)){
                    this.log('discard non-text device data:', msg.subarray(0, 32).toString('hex'),
                        `(${msg.length} bytes, +${Date.now() - socket.sentAt} ms)`);
                    return;
                }
                const reply = msg.toString();
                this.log('device reply:', reply.trim(), `(+${Date.now() - socket.sentAt} ms)`);
                socket.responseQue.push(reply);
            });
            if(!(await this._bindDeviceSocket(socket, device.via.udp, 'devSock'))){
                await this._closeDeviceConnection();
                response.message = 'device command socket could not be opened';
                return response;
            }
            const statusSocket = dgram.createSocket('udp4');
            device.status = statusSocket;
            statusSocket.status = {};
            statusSocket.on('message', msg => {
                const status = msg.toString().split(';');
                for(let i = 0; i < status.length; i++){
                    const data = status[i].split(':');
                    if(data[1] !== undefined){
                        statusSocket.status[data[0]] = parseInt(data[1]);
                    }
                }
            });
            if(!(await this._bindDeviceSocket(statusSocket, device.downstream[0].udp, 'devStatus'))){
                await this._closeDeviceConnection();
                response.message = 'device status socket could not be opened';
                return response;
            }
            await this._deviceCleanup;
            if(device.socket !== socket || !socket.ready || device.status !== statusSocket || !statusSocket.ready){
                response.message = 'device disconnected while opening sockets';
                return response;
            }
            response.result = true;
            response.message = 'ok';
            this.log('device connection finished', elapsed());
            return response;
        }catch(error){
            this.log('device connection failed:', error);
            await this._closeDeviceConnection();
            response.result = false;
            response.message = 'device connection failed: ' + error.message;
            return response;
        }finally{
            this._connecting = false;
        }
    }

    responseReady(sock){
        return sock.responseQue.length;
    }

    /**
     * take the next device reply
     * @param {object} sock - device command socket
     * @param {number} timeout - milliseconds
     * @returns {Promise<string|boolean>} - reply, or false on timeout or when the socket is closed
     */
    popResponse(sock, timeout = 10000){
        // Measure the real time, because the timer interval depends on the PC.
        const deadline = Date.now() + timeout;
        return new Promise(resolve => {
            const watchdog = setInterval(() => {
                if(sock.responseQue.length > 0){
                    clearInterval(watchdog);
                    resolve(sock.responseQue.shift());
                }else if(this._watchdogTerminater || Date.now() >= deadline ||
                    !this._commServ.connected || sock.ready === false){
                    clearInterval(watchdog);
                    resolve(false);
                }
            }, 5);
        });
    }

    log(msg, ...msgs){
        logger.log(msg, ...msgs);
    }
}

module.exports = jtWebSockRepeater;
module.exports.Portal = Portal;
module.exports.Device = Device;
module.exports.maskSecrets = maskSecrets;

