/**
 * @file `child_process` and `fs` module wrapper class for non-english Windows
 *      jtShell.js
 * @module ./jtShell
 * @version 3.00.261206a
 * @author TANAHASHI, Jiro <jt@do-johodai.ac.jp>
 * @license MIT (see 'LICENSE' file)
 * @copyright (C) 2020-2026 jtLab, Hokkaido Information University
 *
 * The main responsibility of this module is to keep command output
 * free from mojibake on non-english Windows.
 *
 * On Windows, commands run through cmd.exe prefixed with
 * `chcp <codepage>>nul`. The default codepage is 65001. Some commands
 * may still use another encoding; use decodePage when necessary.
 * Hiding the window does not guarantee a separate console.
 *
 * you can use option with syncExec(), execSync() and exec():
 * decodePage: codepage which decoding
 */
/** */

const __DEBUG__ = false;

const { logger } = require('./jtDebugConsole');
const child_process = require('child_process');
const fs = require('fs');
const iconv = require('iconv-lite');
const { PassThrough } = require('stream');
const chcp = 'chcp';

/**
 * - defaultOptions
 *  default options for all child_process methods
 * @typedef {object} defaultOptions
 * @property {string} cwd - current working directory of the child process
 */
const _defaultOptions = {
    cwd: process.env.temp,
    encoding: 'buffer'
}

class jtShell{
    /**
     * module initialize
     * @param {number} [codepage] - codepage for child process, default: 65001 on Windows
     * @param {string} [encoding] - character type for stdout, usually 'utf8'
     * @param {object} [options] - default options for exec a child process
     */
    constructor(codepage = null, encoding = 'utf8', options = _defaultOptions){
        /**
         * - character type for stdout
         * @type {string}
         */
        this._encoding = encoding;

        /**
         * - default options for exec a child process
         * @type {object}
         */
        this._options = _defaultOptions;
        this._options = this._mergeOptions(options);

        /**
         * - codepage set on the hidden console for every command
         * @type {number}
         */
        this._codepage = codepage ? codepage : 65001;
    }

    /**
     * merge specific options and default options
     * @param {object} [options]
     */
    _mergeOptions(options = {}){
        let result = options;
        if(result === null){
            result = {};
        }

        for(let key in this._options){
            if(!result.hasOwnProperty(key)){
                result[key] = this._options[key]
            }
        }
        return result;
    }

    /**
     * is Win32
     * @returns {boolean} true if this platform is Win32
     */
    isWin32(){
        let result = false;
        if(process.platform === 'win32'){
            result = true;
        }
        return result;
    }

    /**
     * change or get working directory as default
     * @param {string} dir
     * @returns {string} current working directory
     */
    cwd(dir = null){
        if(dir){
            this._options.cwd = dir;
        }
        return this._options.cwd
    }

    /**
     * get temporary directory on the child process
     * @returns {string}
     */
    temp(){
        return process.env.temp;
    }

    /**
     * build the command line that sets the codepage before the command
     * @param {string} command - the command to run
     * @returns {string}
     */
    _buildCommandLine(command){
        return chcp + ' ' + this._codepage + '>nul & ' + command;
    }

    /**
     * change codepage used for subsequent commands
     * @param {number} codepage
     * @returns {boolean} - returns true if the codepage is accepted by chcp
     */
    changeCodepage(codepage = null){
        let result = false;
        if(codepage){
            if(this.getCurrentCodepage(codepage) == codepage){
                this._codepage = codepage;
                result = true;
            }
        }
        return result;
    }

    /**
     * get current codepage by using chcp command
     *  - without an argument this queries the spawned cmd.exe console
     * @param {number} [codepage]
     * @returns {number|false} - current codepage, returns false when an error is occured
     */
    getCurrentCodepage(codepage = null){
        let result = false;
        let command = chcp;
        if(codepage){
            command += ' ' + codepage;
        }
        const response = child_process.spawnSync(
            'cmd.exe', ['/d', '/s', '/c', '"' + command + '"'],
            {
                windowsVerbatimArguments: true,
                windowsHide: true,
                encoding: 'buffer'
            }
        );
        if(response.status === 0){
            result = this._parseCodepage(response.stdout.toString('ascii'));
            if(!result){
                result = false;
            }
        }
        return result;
    }

    _parseCodepage(stdout){
        let result = null;
        if(stdout){
            const matched = stdout.match(/\d+/g);
            if(matched){
                result = parseInt(matched[matched.length - 1]);
            }
        }
        return result;
    }

    /**
     * codepage translation
     * @param {string|Buffer} source - translation string
     * @param {number|string} [arg_codepage] - decode from: codepage number or 'utf8'
     * @param {string} [encoding] - encode to
     * @returns {string}
     */
    transCodepage(source, arg_codepage = null, encoding = this._encoding){
        let codepage = arg_codepage;
        if(!codepage){
            codepage = this._codepage;
        }
        let cp = 'cp' + codepage;
        if(codepage == 65001 || codepage == 'utf8'){
            cp = 'utf8';
        }
        const buf = Buffer.from(source ? source : '');
        const dec = iconv.decode(buf, cp);
        const enc = iconv.encode(dec, encoding);
        if(__DEBUG__){
            logger.log('buf:', buf);
            logger.log('dec:', dec, cp);
            logger.log('enc:', enc, encoding);
            logger.log('結果:', enc.toString());
        }

        return enc.toString();
    }

    /**
     * get the codepage for decoding from options
     * @param {object} [options]
     * @returns {number|string|null}
     */
    _decodePageFrom(options){
        let result = null;
        if(options && options.decodePage){
            result = options.decodePage;
        }
        return result;
    }

    /**
     * wrapped execSync
     * @param {string} arg_command - the command to run
     * @param {object} [options] - specific options, `decodePage` is also accepted
     * @returns {string} - stdout
     */
    execSync(arg_command, options = null){
        const decodePage = this._decodePageFrom(options);
        const stdout = child_process.execSync(
            this.isWin32() ? this._buildCommandLine(arg_command) : arg_command,
            this._mergeOptions(Object.assign({windowsHide: true}, options))
        );
        return this.transCodepage(stdout, decodePage);
    }

    /**
     * wraped exec
     * @param {string} arg_command - the command to run
     * @param {object} [arg_options] - specific options, `decodePage` is also accepted
     * @param {function} [arg_callback] - called with the output when process terminates, error/stdout/stderr
     * @returns {ChildProcess}
     */
    exec(arg_command, arg_options = null, arg_callback = null){
        let result = null;
        let options = null;
        let callback = null;
        const command = this.isWin32() ? this._buildCommandLine(arg_command) : arg_command;
        if(arg_options){
            if(typeof arg_options === 'function'){
                callback = arg_options;
            }else{
                options = arg_options;
            }
        }
        if(arg_callback){
            callback = arg_callback;
        }
        if(options === null){
            options = {};
        }

        const decodePage = this._decodePageFrom(options);
        options = this._mergeOptions(Object.assign({windowsHide: true}, options));

        if(callback){
            result = child_process.exec(command, options, (error, stdout, stderr) => {
                if(error && error.message){
                    error.message = this.transCodepage(error.message, decodePage);
                }
                callback(
                    error,
                    this.transCodepage(stdout, decodePage),
                    this.transCodepage(stderr, decodePage)
                );
            });
        }else{
            result = child_process.exec(command, options);
        }
        return result;
    }

    /**
     * promisenized exec
     * @param {string} arg_command - the command to run
     * @param {object} [arg_options] - specific options, `decodePage` is also accepted
     * @returns {Promise<object>} - resolves {error, stdout, stderr}, never rejects
     */
    execPromise(arg_command, arg_options = null){
        return new Promise( (resolve) => {
            this.exec(arg_command, arg_options, (error, stdout, stderr) => {
                resolve({error: error, stdout: stdout, stderr: stderr});
            });
        });
    }

    /**
     * run a program without a command shell
     *  - use this for arguments from outside such as SSIDs, because a shell would interpret them
     *  - the codepage is not set, so the output may be localized
     * @param {string} file - the full path of the program
     * @param {string[]} [args] - list of string arguments
     * @param {object} [options] - specific options
     * @returns {Promise<object>} - resolves {error, stdout, stderr}, never rejects
     */
    execFilePromise(file, args = [], options = null){
        return new Promise( (resolve) => {
            child_process.execFile(
                file, args,
                this._mergeOptions(Object.assign({windowsHide: true}, options, {shell: false})),
                (error, stdout, stderr) => {
                    resolve({
                        error: error,
                        stdout: this._decodeLocalized(stdout),
                        stderr: this._decodeLocalized(stderr)
                    });
                }
            );
        });
    }

    /**
     * decode output that is either UTF-8 or Japanese CP932
     * @param {Buffer} source
     * @returns {string}
     */
    _decodeLocalized(source){
        try{
            return new TextDecoder('utf-8', {fatal: true}).decode(source);
        }catch(e){
            return iconv.decode(source, 'cp932');
        }
    }

    /**
     * wraped spawn
     *  - stdout/stderr of the returned object are decoded text streams
     *  - on Windows, the arguments are joined with spaces and never quoted,
     *    so an argument must not contain spaces or characters special to cmd.exe
     * @param {string} arg_command - the command to run
     * @param {string[]} [arg_args] - list of string arguments
     * @param {object} [arg_options] - specific options, `decodePage` is also accepted
     * @returns {object} - {process, stdout, stderr}
     */
    spawn(arg_command, arg_args = null, arg_options = null){
        let args = [];
        let options = null;
        if(arg_args){
            if(Array.isArray(arg_args)){
                args = arg_args;
            }else{
                options = arg_args;
            }
        }
        if(arg_options){
            options = arg_options;
        }
        if(options === null){
            options = {};
        }

        const decodePage = this._decodePageFrom(options);
        options = this._mergeOptions(Object.assign({windowsHide: true}, options));

        let process = null;
        if(this.isWin32()){
            const command = '"' + arg_command + '"'
                + args.map( (arg) => ' ' + arg ).join('');
            process = child_process.spawn(
                'cmd.exe', ['/d', '/s', '/c', '"' + this._buildCommandLine(command) + '"'],
                Object.assign(options, {windowsVerbatimArguments: true})
            );
        }else{
            process = child_process.spawn(arg_command, args, options);
        }

        // pipe stdout/stderr through the codepage translator
        const result = {
            process: process,
            stdout: new PassThrough(),
            stderr: new PassThrough()
        };
        for(const name of ['stdout', 'stderr']){
            if(process[name]){
                process[name].on('data', (data) => {
                    result[name].write(this.transCodepage(data, decodePage));
                });
                process[name].on('end', () => {
                    result[name].end();
                });
            }else{
                result[name].end();
            }
        }
        return result;
    }

    /**
     * synchronous command execution, successor of the `sync-exec` wrapper
     * @param {string} arg_command - the command to run
     * @param {number} [arg_timeout] - milli-seconds to time out
     * @param {object} [arg_options] - specific options, `decodePage` is also accepted
     * @returns {object} - {status, stdout, stderr}
     */
    syncExec(arg_command, arg_timeout = null, arg_options = null){
        let timeout = arg_timeout;
        let options = arg_options;
        if(arg_timeout && typeof arg_timeout === 'object'){
            timeout = arg_options;
            options = arg_timeout;
        }
        if(options === null){
            options = {};
        }
        const decodePage = this._decodePageFrom(options);
        options = this._mergeOptions(Object.assign({windowsHide: true}, options));
        if(timeout){
            options.timeout = timeout;
        }

        let response = null;
        if(this.isWin32()){
            response = child_process.spawnSync(
                'cmd.exe', ['/d', '/s', '/c', '"' + this._buildCommandLine(arg_command) + '"'],
                Object.assign(options, {windowsVerbatimArguments: true})
            );
        }else{
            response = child_process.spawnSync(
                arg_command, Object.assign(options, {shell: true})
            );
        }

        const result = {
            status: response.status === null ? 1 : response.status,
            stdout: this.transCodepage(response.stdout, decodePage),
            stderr: this.transCodepage(response.stderr, decodePage)
        };
        if(response.error){
            result.status = result.status ? result.status : 1;
            result.stderr = result.stderr + response.error.message;
        }
        return result;
    }

    /**
     * wrapped fs.writeFileSync()
     *  - this method write data to temporary directory.
     * @param {string} fileName - (just) file name
     * @param {string|Buffer|TypedArray|DataView} data - data
     * @param {Object|string} options
     * @returns {undefined}
     */
    writeFileSync(fileName, data, options = null){
        let file = fileName;
        if(typeof file === 'string'){
            file = this.temp() + '\\' + fileName;
        }
        if(options){
            fs.writeFileSync(file, data, options);
        }else{
            fs.writeFileSync(file, data);
        }
    }
}

/**
 * default shell instance for using as module
 */
var shell = new jtShell(65001, 'utf8');
function isWin32(){
    return shell.isWin32();
}
function changeCodepage(codepage){
    return shell.changeCodepage(codepage);
}
function getCurrentCodepage(codepage){
    return shell.getCurrentCodepage(codepage);
}
function transCodepage(arg_source, arg_codepage, encoding){
    return shell.transCodepage(arg_source, arg_codepage, encoding);
}
function cwd(dir){
    return shell.cwd(dir);
}
function temp(){
    return shell.temp();
}
function execSync(arg_command, options){
    return shell.execSync(arg_command, options);
}
function syncExec(arg_command, arg_timeout, arg_options){
    return shell.syncExec(arg_command, arg_timeout, arg_options);
}
function exec(arg_command, arg_options, arg_callback){
    return shell.exec(arg_command, arg_options, arg_callback);
}
function execPromise(arg_command, arg_options){
    return shell.execPromise(arg_command, arg_options);
}
function execFilePromise(file, args, options){
    return shell.execFilePromise(file, args, options);
}
function spawn(arg_command, arg_args, arg_options){
    return shell.spawn(arg_command, arg_args, arg_options);
}
function writeFileSync(fileName, data, options){
    shell.writeFileSync(fileName, data, options);
}

module.exports = {
    jtShell,
    shell,
    execSync,
    syncExec,
    exec,
    execPromise,
    execFilePromise,
    spawn,
    writeFileSync,
    isWin32,
    changeCodepage,
    getCurrentCodepage,
    transCodepage,
    cwd,
    temp
};
