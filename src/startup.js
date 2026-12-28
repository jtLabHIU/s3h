/**
 * @file jtS3H - jtLab Scratch 3.0 Helper
 *      startup.js
 * @version 1.05.201206a
 * @author TANAHASHI, Jiro <jt@do-johodai.ac.jp>
 * @license MIT (see 'LICENSE' file)
 * @copyright (C) 2019-2020 jtLab, Hokkaido Information University
 */

const {app, BrowserWindow, Menu, Tray} = require('electron');
const path = require('path');
const sleep = require('./jtSleep');

const WSR = require('./jtWebSockRepeater');
// Bluetooth runs in a separate utility process started on first use.
const BLEHost = require('./ble/jtDevBLEHost');

const shell = require('./jtShell');
// Do not depend on the directory from which the app was launched.
const iconPath = path.join(app.getAppPath(), 'asset', 'icon.png');

let mainWindow = null;
let tray = null;
let repeater = null;
let bleHost = null;

shell.cwd(app.getAppPath());

// 
if(!app.requestSingleInstanceLock()){
  console.log('WSR: already execute');
  app.terminating = true;
}else{
  app.terminating = false;
}

async function startCommServ(){
  bleHost = new BLEHost();
  repeater = new WSR({
    portComm: 5963,
    app: app,
    ble: bleHost
  });
  repeater.addDeviceInfo(
      {
          'name': 'D2D555',
          'ssid': 'TELLO-D2D555',
          'mac': 'D2D555',
          'ip': '',   //192.168.10.1
          'port': {'udp':8889},
          'via': {'udp':8889},
          'downstream': [{'udp':8890}, {'udp':11111}]
      }
  );
  repeater.init();
  return;
}

app.on('window-all-closed', () => {});

// Disconnect the micro:bit and stop the Bluetooth host before exiting.
app.on('before-quit', () => {
  if(bleHost){
    bleHost.stop().catch(error => console.log('Bluetooth host stop failed:', error));
  }
});

// Finish leaving the Tello network before exiting, but never block the exit for long.
let cleanup = null;
let cleanupFinished = false;
app.on('will-quit', event => {
  if(cleanupFinished || !repeater){
    return;
  }
  event.preventDefault();
  if(!cleanup){
    const timeout = new Promise(resolve => setTimeout(resolve, 15000));
    const closing = Promise.resolve().then(() => repeater.close())
      .catch(error => console.log('repeater cleanup failed:', error));
    cleanup = Promise.race([closing, timeout]).then(() => {
      cleanupFinished = true;
      // A short cleanup ends while Electron is still handling this event, and Electron ignores
      // app.quit() until then. Quit in a later turn of the event loop.
      setTimeout(() => app.quit(), 100);
    });
  }
});

app.on('ready', function() {
  mainWindow = new BrowserWindow({
    width: 800,
    height: 600,
    'min-width': 640,
    'min-hight': 480,
    'show': false,
    'accept-first-mouse': true,
    icon: iconPath
  });
  mainWindow.loadURL('file://' + __dirname + '/index.html');

  mainWindow.on('closed', function() {
    mainWindow = null;
    app.quit();
  });

  tray = new Tray(iconPath);
  var contextMenu = Menu.buildFromTemplate([
      { label: 'exit', click(menuItem){ app.quit(); } }
  ]);
  tray.setToolTip('jtS3Helper on ' + app.getAppPath());
  tray.setContextMenu(contextMenu);

  tray.on('click', () => {
    tray.popUpContextMenu(contextMenu);
    //mainWindow.isVisible() ? mainWindow.hide() : mainWindow.show();
  });
});

if(!app.terminating){
  startCommServ();
}

if(process.env.JTS3H_MODE_DEVSERV === undefined || process.env.JTS3H_MODE_DEVSERV.trim() != 'true'){
  let pathAdd = '..\\..\\';
  const appDirectory = path.basename(app.getAppPath());
  if(appDirectory.replace(/\r?\n/g, '').trim() === 's3h'){
    // From the source, use the Desktop build next to this repository.
    pathAdd = '..\\scratch-desktop\\dist\\';
  }
  shell.exec('".\\' + pathAdd + 'win-unpacked\\Scratch 3.exe"', (error) => {
    if(error){
      console.log(error);
    }
    console.log('child process closed. start terminating');
    app.quit();
  });
  console.log('".\\' + pathAdd + 'win-unpacked\\Scratch 3.exe" was invoked as jtBrickTiles');
}else{
  console.log('now waiting for connect jtBrickTiles that running on webpack-dev-server');
}

if(app.terminating){
  app.quit();
}