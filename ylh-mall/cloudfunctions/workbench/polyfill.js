/**
 * Node 16 compatibility shim.
 * Runtime is Nodejs16.13.1; @cloudbase/node-sdk needs Web Streams globals.
 */
var NAMES = ['ReadableStream', 'WritableStream', 'TransformStream', 'ByteLengthQueuingStrategy', 'CountQueuingStrategy'];
try {
  var streamWeb = require('stream/web');
  for (var i = 0; i < NAMES.length; i++) {
    var name = NAMES[i];
    if (typeof global[name] === 'undefined' && streamWeb[name]) {
      global[name] = streamWeb[name];
    }
  }
} catch (e) { }
try {
  if (typeof global.Blob === 'undefined') {
    var bufferModule = require('buffer');
    if (bufferModule.Blob) { global.Blob = bufferModule.Blob; }
  }
} catch (e) { }
module.exports = true;
