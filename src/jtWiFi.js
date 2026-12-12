/**
 * @file synchronized WiFi manager
 *      jtWiFi.js
 * @module ./jtWiFi
 * @version 2.00.261206a
 * @author TANAHASHI, Jiro <jt@do-johodai.ac.jp>
 * @license MIT (see 'LICENSE' file)
 * @copyright (C) 2019-2026 jtLab, Hokkaido Information University
 *
 * Wi-Fi operations are supported on Windows only.
 * Scanning and interface states are taken from `asset/WiFiManager.exe`
 * and `netsh`, both invoked through jtShell so that the output is
 * English UTF-8 and free from mojibake on non-english Windows.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const arp = require('@network-utils/arp-lookup');
const shell = require('./jtShell');
const sleep = require('./jtDevice/jtSleep');
const NetUtil = require('./jtNetUtil');
const { logger } = require('./jtDebugConsole');
const EventEmitter = require('events').EventEmitter;

/** relative path of the Wi-Fi scanner from the app root */
const wifiManager = '\\asset\\WiFiManager.exe';

/** message for unsupported platforms */
const unsupportedMsg = 'Wi-Fi operations are supported on Windows only';

/** confirmation polling for connect/disconnect: interval & tries */
const confirmInterval = 200;
const confirmTries = 30;
/** connection timeouts; the quick one is for a device that may have been turned off */
const connectTimeout = 20000;
const quickConnectTimeout = 10000;
const hostConfirmTimeout = 45000;
/** interval of the progress log while waiting for the device to answer */
const hostProgressInterval = 5000;
/** consecutive failures of a state query regarded as a disconnection */
const maxQueryFailures = 3;

/**
 * - Network:
 *  target device to be connected by this manager
 * @typedef {object} Network
 * @property {string|null} ssid - SSID
 * @property {string|undefined} password - password
 * @property {string|null} mac - MAC address
 * @property {string|null} ip - IP address
 * @property {Portal|null} host - instance of network portal 
 */
/** 
 * - APList:
 *  the list of WiFi Access Points that available now
 * @typedef {object} APList
 * @property {boolean} success - scan successed
 * @property {number} numofap - number of APs
 * @property {Array<Network>} networks - array of network
 * @property {string} msg - result message
 */

 /**
 * - private static APList _aplist
 * @type {APList}
 */
let _aplist = {};


/**
 * - ConnectionState:
 *  the status about current WiFi connection
 * @typedef {object} ConnectionState
 * @property {boolean} success - state query successed
 * @property {string} msg - result message
 * @property {Network} network - the network to be connected
 * @property {boolean} connected - the network was connected
 * @property {string} connection - status description
 * @property {boolean} power - WiFi interface is available
 */

 /**
 * - private static ConnectionState _ifaceState
 * @type {ConnectionState}
 */
let _ifaceState = {};

/**
 * @classdesc synchronized WiFi manager
 */
class jtWiFi{
    /**
     * initialize fields
     * @constructor
     */
    constructor(appPath = null){
        /**
         * path to app
         * @type {string}
         */
        this._appPath = '.'
        if(appPath){
            this._appPath = appPath;
        }

        /**
         * debug flag
         * @type {boolean}
         */
        this._debug = true;

        /**
         * network watchdog
         * @type {object|null}
         */
        this._watchdog = null;

        /**
         * pending interface refresh
         * @type {Promise<boolean>|null}
         */
        this._refreshing = null;

        /**
         * consecutive failures of the state query
         * @type {number}
         */
        this._queryFailures = 0;

        /**
         * Access Point information
         * @type {APList}
         */
        this._aplist = _aplist;
        this._aplist = {
            success: false,
            numofap: 0,
            networks: [
                {
                    ssid: null,
                    mac: null,
                    ip: null,
                    host: null
                }
            ],
            msg: 'not scanned yet'
        };

        /**
         * WiFi interface information
         * @type {ConnectionState}
         */
        this._ifaceState = _ifaceState
        this._ifaceState = {
            success: false,
            msg: 'not connected yet',
            network: {
                ssid: null,
                mac: null,
                ip: null,
                host: null
            },
            connected: false,
            connection: 'disconnected',
            power: false
        };

        /**
         * the AP as network infrastructure
         * @type {Network|null}
         */
        this._infraAP = null;

        /**
         * SSID of the device which this module connected to by itself
         * @type {string|null}
         */
        this._deviceSSID = null;

        /**
         * the device connected to last time
         * @type {Network|null}
         */
        this._lastDevice = null;

        this.event = new EventEmitter;
    }

    /**
     * WiFi network object
     * @readonly
     * @returns {APList} - aplist
     */
    get aplist(){
        return this._aplist;
    }

    get connectionState(){
        return this._ifaceState;
    }

    /**
     * report that this platform can't manage Wi-Fi
     * @returns {boolean} - always false
     */
    _notSupported(){
        logger.log('jtWiFi:', unsupportedMsg);
        return false;
    }

    /**
     * initialize WiFi connector and scan APs
     * @param {boolean} debug - debug mode
     * @param {string|null} targetSSID - direct device network, not an infrastructure AP
     * @returns {number} - number of APs
     */
    async init(debug = true, targetSSID = null){
        this._debug = debug;
        if(!shell.isWin32()){
            this._notSupported();
            this._aplist.msg = unsupportedMsg;
            this._ifaceState.msg = unsupportedMsg;
            return 0;
        }
        if(!fs.existsSync(this._appPath + wifiManager)){
            const msg = 'WiFiManager.exe not found: ' + this._appPath + wifiManager;
            logger.log('jtWiFi:', msg);
            this._aplist.msg = msg;
            return 0;
        }

        const [result, state] = await Promise.all([this.scan(), this._queryIfaceState()]);
        await this._rememberInfraAP(state, targetSSID);

        return result;
    }

    /**
     * remember the latest network used before a device to return to it
     * @param {object} state - result of _queryIfaceState()
     * @param {string|null} targetSSID - direct device network, not an infrastructure AP
     */
    async _rememberInfraAP(state, targetSSID){
        if(state.success && state.connection === 'connected' &&
            state.ssid !== targetSSID && state.ssid !== this._deviceSSID &&
            (!this._infraAP || this._infraAP.ssid !== state.ssid)){
            const network = await this.lookup(state.ssid);
            this._infraAP = {
                ssid: state.ssid,
                mac: network ? network.mac : null,
                ip: null
            };
        }
    }

    /**
     * forget the network to return to if the interface is not connected to any network
     *  - a connection in progress or the device network keeps it
     *  - call this after refreshIfaceState()
     * @returns {boolean} - true if there is no network to return to
     */
    forgetUnusedInfraAP(){
        if(this.connectionState.success && this.connectionState.connection === 'disconnected'){
            this._infraAP = null;
        }
        return !this._infraAP;
    }

    /**
     * get the device connected to last time, to connect to it again without a scan that takes seconds
     *  - another device needs a scan, and so does the next connection to the last one
     *  - call this after refreshIfaceState()
     * @param {string} ssid - SSID of the device to connect to
     * @returns {Promise<Network|null>} - null if a scan is needed
     */
    async recallDevice(ssid){
        if(!this._lastDevice || this._lastDevice.ssid !== ssid){
            this._lastDevice = null;
            return null;
        }
        await this._rememberInfraAP({
            success: this.connectionState.success,
            connection: this.connectionState.connection,
            ssid: this.connectionState.network.ssid
        }, ssid);
        return {...this._lastDevice};
    }

    /**
     * query the current interface state from `netsh wlan show interfaces`
     *  - jtShell makes the output English, so the labels are stable
     * @returns {object} - {success, msg, ssid, connection, power}
     */
    async _queryIfaceState(){
        const result = {
            success: false,
            msg: '',
            ssid: null,
            connection: 'disconnected',
            power: false
        };
        if(!shell.isWin32()){
            result.msg = unsupportedMsg;
            return result;
        }
        const response = await shell.execPromise('netsh wlan show interfaces');
        if(response.error){
            result.msg = response.stdout + response.stderr;
            return result;
        }
        for(const line of response.stdout.split('\r\n')){
            const state = line.match(/^\s*State\s*:\s*(.+?)\s*$/);
            if(state){
                result.power = true;
                result.connection = state[1].toLowerCase();
            }
            // `SSID` must not match the `BSSID` line
            const ssid = line.match(/^\s*SSID\s*:\s*(.+?)\s*$/);
            if(ssid && !result.ssid){
                result.ssid = ssid[1];
            }
        }
        result.success = result.power;
        if(!result.success){
            result.msg = 'no Wi-Fi interface found';
        }else{
            result.msg = 'success';
        }
        return result;
    }

    /**
     * scan APs by WiFiManager
     * @returns {number} - number of APs
     */
    async scan(){
        let result = 0;
        let aplist = this._aplist;
        if(!shell.isWin32()){
            this._notSupported();
            aplist.success = false;
            aplist.numofap = 0;
            aplist.networks = [];
            aplist.msg = unsupportedMsg;
            return 0;
        }
        try{
            const command = '"' + this._appPath + wifiManager + '" scan --mode bssid';
            const response = await shell.execPromise(command);
            if(response.error){
                throw new Error('WiFiManager scan failed: '
                    + response.stdout + response.stderr);
            }
            // parse lines like:
            // 1. BSSID: XX:XX:XX:XX:XX:XX, SSID: name, RSSI: -40 dBm, LinkQuality: 93%,
            //    Freq: 2437.0 MHz (2.4 GHz), Type: Infrastructure, PHY: He
            const networks = [];
            for(const line of response.stdout.split('\r\n')){
                const bss = line.match(
                    /^\s*\d+\.\s+BSSID:\s*([0-9A-Fa-f:]+),\s*SSID:\s*(.*?),\s*RSSI:\s*(-?\d+)\s*dBm,\s*LinkQuality:\s*(\d+)%,\s*Freq:\s*([\d.]+)\s*MHz\s*\(([^)]*)\)/
                );
                if(bss){
                    networks.push({
                        mac: bss[1].toUpperCase(),
                        ssid: bss[2],
                        rssi: parseInt(bss[3]),
                        signal_level: parseInt(bss[3]),
                        quality: parseInt(bss[4]),
                        freq: parseFloat(bss[5]),
                        band: bss[6],
                        ip: null,
                        host: null
                    });
                }
            }
            aplist.success = true;
            aplist.numofap = networks.length;
            aplist.networks = networks;
            aplist.msg = networks.length + ' BSS entries found';
            result = aplist.numofap;
        }catch(e){
            aplist.success = false;
            aplist.numofap = 0;
            aplist.networks = [];
            aplist.msg = e;
            if(this._debug){
                logger.log(e);
            }
        }
        _aplist = aplist;
        return result;
    }

    /**
     * search the AP from this._apilist by SSID
     * @param {string} ssid - SSID which is search for
     * @returns {boolean} - search result
     */
    async search(ssid = null){
        let result = false;
        await this._aplist.networks.filter( (value, index, array) => {
            if(value.ssid === ssid){
                result = true;
            }
        });
        return result;
    }
    
    /**
     * get Network object from SSID or MAC address
     * @param {string} ssidOrMac - SSID or MAC address
     * @returns {Network|boolean} - the Network object if found
     */
    async lookup(ssidOrMac){
        let result = false;
        let source = '';
        this._aplist.networks.filter((item, index)=>{
            if(ssidOrMac.split(':').length == 6){
                source = item.mac;
            }else{
                source = item.ssid;
            }
            if(source.toUpperCase() == ssidOrMac.toUpperCase().trim()){
                result = item;
            }
        });
        return result;
    }

    /**
     * refresh to current connection status
     * @returns {boolean} - one of state were changed
     */
    async refreshIfaceState(){
        if(this._refreshing){
            return this._refreshing;
        }
        this._refreshing = (async () => {
            let result = false;
            const state = await this._queryIfaceState();
            // A failed query does not tell whether the network is lost, so keep the connection for a while.
            this._queryFailures = state.success ? 0 : this._queryFailures + 1;
            if(this._queryFailures && this._ifaceState.connected && this._queryFailures < maxQueryFailures){
                logger.log('jtWiFi: state query failed:', state.msg);
                return false;
            }
            const previousConnected = this._ifaceState.connected;
            const previousSSID = this._ifaceState.network.ssid;
            const ssidChanged = state.ssid !== this._ifaceState.network.ssid;
            const connected = state.success && state.connection === 'connected';
            if(
                (state.success != this._ifaceState.success) ||
                (state.msg != this._ifaceState.msg) ||
                (state.ssid != this._ifaceState.network.ssid) ||
                (state.connection != this._ifaceState.connection) ||
                (state.power != this._ifaceState.power)
            ){
                result = true;
                if(ssidChanged || !connected){
                    this.stop();
                    this._ifaceState.network = {ssid: state.ssid, mac: null, ip: null, host: null};
                }
                this._ifaceState.success = state.success;
                this._ifaceState.msg = state.msg;
                this._ifaceState.network.ssid = state.ssid;
                this._ifaceState.connection = state.connection;
                this._ifaceState.power = state.power;
                this._ifaceState.connected = connected;

                if(previousConnected && (ssidChanged || !connected)){
                    // tell whether the lost network is the device which this module connected to,
                    // and which network it was
                    this.event.emit('disconnected',
                        Boolean(previousSSID) && previousSSID === this._deviceSSID, previousSSID);
                }
                if(connected && (ssidChanged || !previousConnected)){
                    this.event.emit('connected');
                }
                if(this._debug){
                    logger.log('refreshIfaceState: state change');
                }
            }
            return result;
        })();
        try{
            return await this._refreshing;
        }finally{
            this._refreshing = null;
        }
    }

    /**
     * returns true if this module connected to infrastructure AP
     * @returns {boolean}
     */
    isConnectedToInfraAP(){
        let result = false;
        if(this.connectionState.connected && this._infraAP && this.connectionState.network.ssid == this._infraAP.ssid){
            result = true;
        }
        return result;
    }

    /**
     * connect to infrastructure AP simply
     */
    async connectToInfraAP(){
        if(!shell.isWin32()){
            this._notSupported();
            return;
        }
        if(!this.isConnectedToInfraAP() && this._infraAP){
            if(this.connectionState.connected){
                await this.disconnect();
            }
            await this.scan();
            await this._netshConnect(this._infraAP.ssid);
            await this.refreshIfaceState();
        }
    }

    /**
     * escape a string for a WLAN profile XML
     * @param {string} text
     * @returns {string}
     */
    _escapeXml(text){
        return String(text)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&apos;');
    }

    /**
     * build a WLAN profile XML for an open or WPA2PSK network
     * @param {Network} network - target network
     * @returns {string} - profile XML
     */
    _buildProfileXml(network){
        const ssid = this._escapeXml(network.ssid);
        const hex = Buffer.from(network.ssid, 'utf8').toString('hex').toUpperCase();
        let security =
            '            <authEncryption>\r\n' +
            '                <authentication>open</authentication>\r\n' +
            '                <encryption>none</encryption>\r\n' +
            '                <useOneX>false</useOneX>\r\n' +
            '            </authEncryption>\r\n';
        if(network.password !== undefined && network.password !== null && network.password !== ''){
            security =
                '            <authEncryption>\r\n' +
                '                <authentication>WPA2PSK</authentication>\r\n' +
                '                <encryption>AES</encryption>\r\n' +
                '                <useOneX>false</useOneX>\r\n' +
                '            </authEncryption>\r\n' +
                '            <sharedKey>\r\n' +
                '                <keyType>passPhrase</keyType>\r\n' +
                '                <protected>false</protected>\r\n' +
                '                <keyMaterial>' + this._escapeXml(network.password) + '</keyMaterial>\r\n' +
                '            </sharedKey>\r\n';
        }
        return '<?xml version="1.0"?>\r\n' +
            '<WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1">\r\n' +
            '    <name>' + ssid + '</name>\r\n' +
            '    <SSIDConfig>\r\n' +
            '        <SSID>\r\n' +
            '            <hex>' + hex + '</hex>\r\n' +
            '            <name>' + ssid + '</name>\r\n' +
            '        </SSID>\r\n' +
            '    </SSIDConfig>\r\n' +
            '    <connectionType>ESS</connectionType>\r\n' +
            '    <connectionMode>manual</connectionMode>\r\n' +
            '    <MSM>\r\n' +
            '        <security>\r\n' +
            security +
            '        </security>\r\n' +
            '    </MSM>\r\n' +
            '</WLANProfile>\r\n';
    }

    /**
     * returns true when a wireless profile for the SSID is saved
     * @param {string} ssid
     * @returns {boolean}
     */
    async _hasProfile(ssid){
        let result = false;
        const response = await shell.execPromise('netsh wlan show profiles');
        if(!response.error){
            for(const line of response.stdout.split('\r\n')){
                const profile = line.match(/^\s*All User Profile\s*:\s*(.+?)\s*$/);
                if(profile && profile[1] === ssid){
                    result = true;
                }
            }
        }
        return result;
    }

    /**
     * request connection to a saved profile by netsh
     *  - anyone nearby can choose an SSID, so it must never reach a command shell
     * @param {string} ssid
     * @returns {Promise<object>} - {error, stdout, stderr}
     */
    _netshConnect(ssid){
        const netsh = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'netsh.exe');
        return shell.execFilePromise(netsh, ['wlan', 'connect', 'name=' + ssid, 'ssid=' + ssid]);
    }

    /**
     * request connection by netsh and wait until the state is confirmed
     * @param {Network} network - AP which try to connect
     * @param {boolean} quick - give up early
     * @returns {object} - {success, msg}
     */
    async _connectByNetsh(network, quick = false){
        const result = {success: false, msg: ''};
        const direct = Boolean(this._lastDevice) && this._lastDevice.ssid === network.ssid;

        // prepare a profile unless the SSID is already saved,
        // existing profiles are left untouched
        if(!direct && !(await this._hasProfile(network.ssid))){
            const fileName = 'jtWiFi_profile.xml';
            shell.writeFileSync(fileName, this._buildProfileXml(network));
            const profilePath = shell.temp() + '\\' + fileName;
            const added = await shell.execPromise(
                'netsh wlan add profile filename="' + profilePath + '"'
            );
            try{
                fs.unlinkSync(profilePath);
            }catch(e){}
            if(added.error){
                result.msg = 'profile creation failed: '
                    + added.stdout + added.stderr;
                return result;
            }
        }

        const connect = await this._netshConnect(network.ssid);
        if(connect.error){
            result.msg = 'connection request failed: '
                + connect.stdout + connect.stderr;
            return result;
        }

        // the request returns immediately, confirm by polling the state
        const deadline = Date.now() + (quick || direct ? quickConnectTimeout : connectTimeout);
        while(Date.now() < deadline){
            const state = await this._queryIfaceState();
            if(state.connection === 'connected' && state.ssid === network.ssid){
                result.success = true;
                result.msg = 'connected';
                return result;
            }
            await sleep(confirmInterval);
        }
        result.msg = 'connection confirmation timed out';
        return result;
    }

    /**
     * connect to AP and awake network watchdog
     * @param {Network} network - AP's SSID which try to connect, default:_infraAP
     * @param {string} target - The IP address which host is watch from watchdog
     * @param {boolean} quick - give up the Wi-Fi connection early
     * @returns {object} - {success, msg}
     */
    async connect(network = this._infraAP, target = null, quick = false){
        if(!shell.isWin32()){
            this._notSupported();
            return {success: false, msg: unsupportedMsg};
        }
        if(!network || !network.ssid){
            logger.log('jtWiFi:connect: no target network specified');
            return {success: false, msg: 'no target network specified'};
        }
        const startedAt = Date.now();
        try{
            await this.refreshIfaceState();
            this.stop();
            if(!this.connectionState.success){
                return {success: false, msg: this.connectionState.msg};
            }
            if(!this.connectionState.connected || this.connectionState.network.ssid !== network.ssid){
                this._deviceSSID = network.ssid;
                const result = await this._connectByNetsh(network, quick);
                logger.log('jtWifi:connect:result', result, `(+${Date.now() - startedAt} ms)`);
                if(!result.success){
                    // Scan and prepare the profile again next time.
                    this._lastDevice = null;
                    return result;
                }
            }
            if(!arp.isMAC(network.mac)){
                throw new Error('Invalid MAC address for ARP lookup');
            }
            const mac = network.mac.toLowerCase().replace(/-/g, ':');
            const probe = new NetUtil();
            const deadline = Date.now() + hostConfirmTimeout;
            const progress = {attempts: 0, last: null, loggedAt: 0};
            while(Date.now() < deadline){
                // Check the Wi-Fi state during the ping, so that a retry does not take longer.
                const [{entry, ip, alive}] = await Promise.all([
                    this._probeDevice(probe, mac, target),
                    this.refreshIfaceState()
                ]);
                this._logHostProgress(progress, startedAt, {entry, ip, alive});
                if(!this.connectionState.connected || this.connectionState.network.ssid !== network.ssid){
                    return {success: false, msg: 'target Wi-Fi disconnected during host confirmation'};
                }
                if(alive){
                    await this.refreshIfaceState();
                    if(!this.connectionState.connected || this.connectionState.network.ssid !== network.ssid){
                        return {success: false, msg: 'target Wi-Fi disconnected during host confirmation'};
                    }
                    this._lastDevice = {...network};
                    const host = new NetUtil(ip);
                    this._ifaceState.network = {...network, ip, host};
                    host.event.on('dead', () => {
                        if(this._ifaceState.network.host === host){
                            this.disconnect().catch(error => logger.log('jtWiFi:disconnect error:', error));
                        }
                    });
                    host.startWatchdog();
                    this._watchdog = setInterval(() => {
                        this.refreshIfaceState().catch(error => logger.log('jtWiFi:refresh error:', error));
                    }, 1000);
                    logger.log('jtWiFi:startWatchdog: success', `(+${Date.now() - startedAt} ms)`);
                    return {
                        success: true,
                        msg: entry ? 'connected' : 'connect successfully but arp lookup failed'
                    };
                }
                const remaining = deadline - Date.now();
                if(remaining > 0){
                    await sleep(Math.min(confirmInterval, remaining));
                }
            }
            logger.log('jtWiFi: host confirmation timed out:', network.ssid);
            return {success: false, msg: 'host confirmation timed out after 45 seconds'};
        }catch(e){
            logger.log('connect error:', e);
            this.stop();
            return {success: false, msg: 'WiFi connection or host lookup failed'};
        }
    }

    /**
     * log how the device is answering while the connection is confirmed
     *  - only changes and a periodic line are logged, so that the wait can be traced
     *    without flooding the console (for example, a late IPv4 address of this PC)
     * @param {object} progress - {attempts, last, loggedAt} kept during one confirmation
     * @param {number} startedAt - start time of the connection
     * @param {object} probe - {entry, ip, alive} from _probeDevice()
     */
    _logHostProgress(progress, startedAt, {entry, ip, alive}){
        progress.attempts++;
        const elapsed = Date.now() - startedAt;
        const state = [
            'local IPv4: ' + (this._localIPv4().join(', ') || 'none'),
            'ARP: ' + (entry ? entry.ip : 'none'),
            'ping ' + ip + ': ' + (alive ? 'alive' : 'no answer')
        ].join(', ');
        if(state !== progress.last || alive || elapsed - progress.loggedAt >= hostProgressInterval){
            logger.log('jtWiFi:host check #' + progress.attempts, state, `(+${elapsed} ms)`);
            progress.last = state;
            progress.loggedAt = elapsed;
        }
    }

    /**
     * IPv4 addresses of this PC except loopback
     * @returns {string[]} - "interface address" pairs
     */
    _localIPv4(){
        const result = [];
        try{
            const interfaces = os.networkInterfaces();
            for(const name in interfaces){
                for(const param of interfaces[name]){
                    if(!param.internal && (param.family === 'IPv4' || param.family === 4)){
                        result.push(name + ' ' + param.address);
                    }
                }
            }
        }catch(e){
            result.push('unknown');
        }
        return result;
    }

    /**
     * look for a device by its MAC address and ping it
     * @param {NetUtil} probe
     * @param {string} mac - MAC address in lower case
     * @param {string} target - IP address to use when the MAC address is not in the ARP table
     * @returns {Promise<object>} - {entry, ip, alive}
     */
    async _probeDevice(probe, mac, target){
        const table = await arp.getTable();
        const entry = table.findLast(item => item.mac === mac);
        const ip = entry ? entry.ip : target;
        const result = await probe.ping(ip);
        return {entry, ip, alive: Boolean(result && result.alive)};
    }

    /**
     * disconnect from current AP and recall network watchdog
     * @returns {object|boolean} - false:error
     */
    async disconnect(){
        let result = false;
        if(!shell.isWin32()){
            this._notSupported();
            return result;
        }
        try{
            this.stop();
            const response = await shell.execPromise('netsh wlan disconnect');
            if(response.error){
                throw new Error('disconnection request failed: '
                    + response.stdout + response.stderr);
            }
            // the request returns immediately, confirm by polling the state
            result = {success: false, msg: 'disconnection confirmation timed out'};
            for(let i = 0; i < confirmTries; i++){
                const state = await this._queryIfaceState();
                if(state.connection !== 'connected'){
                    result = {success: true, msg: 'disconnected'};
                    break;
                }
                await sleep(confirmInterval);
            }
            await this.refreshIfaceState();
            logger.log('jtWiFi:disconnect:', result.msg);
        }catch(e){
            if(this._debug){
                logger.log('disconnect error:', e);
            }
        }
        return result;
    }

    /**
     * leave a device network and return to the network used before it
     *  - any other network is left untouched
     * @param {string|null} ssid - device network, default: the one this module connected to
     * @returns {boolean} - true if the device network was left
     */
    async leaveDevice(ssid = this._deviceSSID){
        if(!ssid){
            return false;
        }
        // Include a connection in progress, which would complete later.
        const state = await this._queryIfaceState();
        if(!state.success || state.connection === 'disconnected' || state.ssid !== ssid){
            return false;
        }
        await this.disconnect();
        await this.connectToInfraAP();
        return true;
    }

    /**
     * stop watchdogs
     */
    stop(){
        if(this._ifaceState.network.host){
            this._ifaceState.network.host.stopWatchdog();
        }
        this._ifaceState.network.host = null;
        this._ifaceState.network.ip = null;
        if(this._watchdog){
            clearInterval(this._watchdog);
            this._watchdog = null;
        }
    }

    
    log(msg, ...msgs){
        logger.log(msg, ...msgs);
    }
}

module.exports = jtWiFi;
