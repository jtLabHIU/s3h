/**
 * @file classes for Scratch Mesh network server with Remote Sensors Protocol
 *      jtMesh.js
 * @module ./jtMesh
 * @version 0.01.200310a
 * @author TANAHASHI, Jiro <jt@do-johodai.ac.jp>
 * @license MIT (see 'LICENSE' file)
 * @copyright (C) 2020 jtLab, Hokkaido Information University
 */
/** */
const net = require('net');
const { logger } = require('./jtDebugConsole');

/**
 * Mesh data object
 * @typedef {object} MeshData
 * @property {number} clientID - sender clientID
 * @property {string} messageType - message(broadcast/sensor-update/peer-name)
 * @property {string} key - message key
 * @property {string|null} value - message value
 */

/** largest Mesh packet accepted, to drop a broken stream instead of waiting forever */
const MAX_PACKET_LENGTH = 1024 * 1024;

/**
 * take complete packets of Remote Sensors Protocol from received bytes
 *  - a packet is a 4-byte big-endian length and a UTF-8 message
 *  - a packet split over several receptions is kept in `rest` until it is complete
 * @param {Buffer} buffer - bytes received so far
 * @returns {{messages: string[], rest: Buffer}} - complete messages and the remaining bytes
 */
function readMeshPackets(buffer){
    const messages = [];
    let rest = buffer;
    while(rest.length >= 4){
        const length = rest.readUInt32BE(0);
        if(length > MAX_PACKET_LENGTH){
            logger.log('invalid Mesh packet: too long, received data is dropped:', length);
            return {messages, rest: Buffer.alloc(0)};
        }
        if(rest.length < length + 4){
            break;
        }
        messages.push(rest.toString('utf8', 4, length + 4).trimEnd());
        rest = rest.subarray(length + 4);
    }
    return {messages, rest};
}

/**
 * split the body of a Mesh message into tokens
 * @param {string} body - message without its type
 * @returns {string[]} - tokens without quotes
 */
function tokenizeMeshMessage(body){
    const tokens = [];
    let pos = 0;
    while(pos < body.length){
        if(body[pos] === ' '){
            pos++;
            continue;
        }
        let token = '';
        if(body[pos] === '"'){
            // a quoted token ends at a single quote; `""` stands for a quote
            pos++;
            while(pos < body.length){
                if(body[pos] === '"'){
                    if(body[pos + 1] === '"'){
                        token += '"';
                        pos += 2;
                        continue;
                    }
                    pos++;
                    break;
                }
                token += body[pos++];
            }
        }else{
            while(pos < body.length && body[pos] !== ' '){
                token += body[pos++];
            }
        }
        tokens.push(token);
    }
    return tokens;
}

/**
 * parse Mesh message
 *  - `sensor-update` takes pairs of a name and a value, the other types take names
 *  - a quoted token may contain spaces and `""` for a quote, and may be empty
 * @param {number} [clientID=-1] - who is this message from
 * @param {String} message - Mesh message
 * @returns {MeshData[]} - Mesh message array, empty for an invalid message
 */
function parseMeshMessage(clientID = -1, message = null){
    const result = [];
    if(!message){
        return result;
    }
    const pos = message.indexOf(' ');
    if(pos<0 || pos>32){
        /** @todo what is `send-vars`? it looks indicate `loopback` */
        logger.log('invalid Mesh message: no or too long message type.');
        logger.log(message);
        return result;
    }
    const messageType = message.slice(0, pos).toLowerCase();
    const tokens = tokenizeMeshMessage(message.slice(pos + 1));
    if(messageType === 'sensor-update'){
        for(let i = 0; i < tokens.length; i += 2){
            result.push({
                'clientID': clientID,
                'messageType': messageType,
                'key': tokens[i],
                'value': i + 1 < tokens.length ? tokens[i + 1] : null
            });
        }
    }else{
        for(const token of tokens){
            result.push({
                'clientID': clientID,
                'messageType': messageType,
                'key': token,
                'value': null
            });
        }
    }
    return result;
}

/**
 * quote a Mesh token
 * @param {string|number|null} token
 * @returns {string} - quoted token with `""` for a quote
 */
function quoteMeshToken(token){
    const text = token === null || token === undefined ? '' : String(token);
    return '"' + text.replace(/"/g, '""') + '"';
}

/** */
class jtMeshServer{
    constructor(){
        this.stop();
    }

    get isRunning(){
        return this._running;
    }

    /**
     * stop Mesh server
     */
    async stop(){
        if(this._running){
            await this._server.close();
        }
        this._sensors = {};
        this._server = {};
        this._client = [];
        this._running = false;
        this._clientID = 0;
    }

    /**
     * start Mesh server
     * @param {boolean} [restart =false] - restart the server evenif the server is running
     * @returns {boolean} - returns `false` when the server is running and caller doesn't want to restart the server 
     */
    async start(restart =false){
        let result = false;
        if(restart || !this._running){
            this._sensors = {};
            this._client = [];
            this._server = net.createServer(socket => {
                logger.log(`client #${this._clientID} connected.`);
                socket.clientID = this._clientID++;
                socket.alive = true;
                socket.inputBuffer = Buffer.from([]);
                socket.clientVer = 0;
                socket.encoding = 'utf8';
                this._client[socket.clientID] = socket;
                socket.on('error', () => {
                    socket.alive = false;
                });
                socket.on('data', data => {
                    const {messages, rest} = readMeshPackets(Buffer.concat([socket.inputBuffer, data]));
                    socket.inputBuffer = rest;
                    for(const message of messages){
                        const meshData = this.parseMeshMessage(socket.clientID, message);
                        if(!meshData.length){
                            continue;
                        }

                        // server side command recognizer
                        meshData.forEach( mes => {
                            if(mes.messageType == 'peer-name'){
                                if(mes.key == 'anonymous'){
                                    socket.clientVer = 1.4;
                                }else{
                                    socket.clientVer = parseInt(mes.key);
                                }
                            }
                        });

                        // broadcast a Mesh packet to clients
                        /** @todo: please consider: send JSON stringified packet directly for jtS3H clients */
                        const packet = this.composeMeshMessage(meshData);

                        for(let element of this._client){
                            if(element && element.clientID != socket.clientID && element.alive){
                                logger.log(`sent data to client #${element.clientID}`)
                                element.write(packet);
                            }
                        }

                        logger.log(`from client #${socket.clientID}`, packet);
                    }
                });
                socket.on('close', () => {
                    logger.log(`client #${socket.clientID} disconnected.`);
                    socket.alive = false;
                    this._client[socket.clientID] = null;
                })
            }).listen(42001);
            this._running = true;
            result = true
        }
        return result;
    }

    /**
     * parse Mesh message
     * @param {number} [clientID=-1] - who is this message from
     * @param {String} message - Mesh message
     * @returns {MeshData[]} - Mesh message array, empty for an invalid message
     */
    parseMeshMessage(clientID = -1, message = null){
        return parseMeshMessage(clientID, message);
    }

    /**
     * compose Mesh message
     * @param {MeshData|MeshData[]} datum - Mesh message object or its array of `sensor-update`
     * @returns {Buffer|null} - a packet described by Remote Sensors Protocol
     */
    composeMeshMessage(datum){
        let result = null;
        if(typeof datum === 'object'){
            let meshData = [];
            let message = '';
            let lastMessage = null;
            let messages = [];
            let length = 0;
            let pos = 0;

            // argument regulation
            if(Array.isArray(datum)){
                meshData = datum;
            } else {
                meshData.push(datum);
            }

            // push all messages as buffer
            for(const element of meshData){
                if(element.messageType !== lastMessage){
                    lastMessage = element.messageType;
                    if(message){
                        const strbuf = Buffer.from(message);
                        messages.push(strbuf);
                        length += strbuf.length + 4;
                    }
                    message = element.messageType;
                }
                message = `${message} ${quoteMeshToken(element.key)}`
                // a sensor value is always sent, so that the pairs stay aligned
                if(element.messageType === 'sensor-update' || (element.value !== null && element.value !== undefined && element.value !== '')){
                    message = `${message} ${quoteMeshToken(element.value)}`
                }
            }
            const strbuf = Buffer.from(message);
            messages.push(strbuf);
            length += strbuf.length + 4;

            // compose all messages
            result = Buffer.allocUnsafe(length);
            for(const element of messages){
                result.writeInt32BE(element.length,pos);
                element.copy(result, pos + 4);
                pos += element.length + 4;
            }
        }
        return result
    }
}

const meshServer = new jtMeshServer();

module.exports = {
    jtMeshServer,
    meshServer,
    readMeshPackets,
    parseMeshMessage
}