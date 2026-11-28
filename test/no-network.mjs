// Preload (node --import): any attempt to use the network throws.
// The server must start and answer with this loaded (MEMORY-SPEC 1.3, 5).
import net from "node:net";
import tls from "node:tls";
import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import dgram from "node:dgram";

const no = (what) => () => { throw new Error(`NETWORK BLOCKED: ${what}`); };
net.connect = net.createConnection = no("net.connect");
net.Socket.prototype.connect = no("net.Socket.connect");
net.createServer = no("net.createServer");
tls.connect = no("tls.connect");
http.request = http.get = no("http.request");
http.createServer = no("http.createServer");
https.request = https.get = no("https.request");
https.createServer = no("https.createServer");
dgram.createSocket = no("dgram.createSocket");
for (const k of ["lookup", "resolve", "resolve4", "resolve6", "resolveAny"]) {
  dns[k] = no(`dns.${k}`);
  dns.promises[k] = no(`dns.promises.${k}`);
}
globalThis.fetch = no("fetch");
globalThis.WebSocket = undefined;
