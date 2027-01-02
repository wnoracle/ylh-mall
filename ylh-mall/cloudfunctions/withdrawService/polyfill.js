/**
 * Node 16 compatibility shim.
 *
 * The cloud function runtime here is Nodejs16.13.1, where the WHATWG Web Streams
 * globals (ReadableStream / WritableStream / TransformStream / ...) are NOT
 * exposed on globalThis. @cloudbase/node-sdk (pulled in by wx-server-sdk)
 * references them at load time and throws "WritableStream is not defined".
 *
 * `stream/web` has shipped since Node 16.5, so we simply re-export it as globals.
 * On Node 18+ the globals already exist and this file is a no-op.
 */
var NAMES = [
  'ReadableStream',
  'WritableStream',
  'TransformStream',
  'ByteLengthQueuingStrategy',
  'CountQueuingStrategy'
];

try {
  var streamWeb = require('stream/web');
  for (var i = 0; i < NAMES.length; i++) {
    var name = NAMES[i];
    if (typeof global[name] === 'undefined' && streamWeb[name]) {
      global[name] = streamWeb[name];
    }
  }
} catch (e) { /* older runtime without stream/web: leave globals untouched */ }

try {
  if (typeof global.Blob === 'undefined') {
    var bufferModule = require('buffer');
    if (bufferModule.Blob) { global.Blob = bufferModule.Blob; }
  }
} catch (e) { /* ignore */ }

module.exports = true;
