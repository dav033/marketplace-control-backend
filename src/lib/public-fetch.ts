/**
 * GET de páginas de terceros sin dejar que apunten hacia dentro: el servidor tiene otros servicios.
 * Se comprueba la dirección a la que de verdad se conecta, en cada redirección.
 */
import { lookup } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { networkInterfaces } from 'node:os';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';

const MAX_REDIRECTS = 5;
const MAX_BYTES = 3_000_000;

const blocked = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) blocked.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['2001::', 32], ['2001:db8::', 32], ['2002::', 16]] as const) blocked.addSubnet(net, bits, 'ipv6');
// La IP pública de este mismo servidor también lleva a sus servicios.
for (const own of Object.values(networkInterfaces()).flat()) {
  if (own) blocked.addAddress(own.address, own.family === 'IPv6' ? 'ipv6' : 'ipv4');
}
/** En IPv6 solo vale lo global: queda fuera lo local, lo privado y lo que envuelve una IPv4. */
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  return family === 6 && globalV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}

const refused = () => new Error('destino no permitido');

const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, list) => {
    if (error) return callback(error, '', 0);
    if (!list.length || !list.every(item => isPublicAddress(item.address))) return callback(refused(), '', 0);
    if (options.all) return (callback as unknown as (error: null, addresses: typeof list) => void)(null, list);
    callback(null, list[0].address, list[0].family);
  });
};

function checkTarget(url: URL): void {
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const internal = isIP(host) ? !isPublicAddress(host) : !host.includes('.') || /\.(localhost|local|internal|home\.arpa)$/i.test(host);
  if (!/^https?:$/.test(url.protocol) || internal) throw refused();
}

function get(url: URL, headers: Record<string, string>, signal: AbortSignal): Promise<Response> {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    client.get(url, { headers: { ...headers, 'accept-encoding': 'identity' }, signal, lookup: publicLookup, agent: false }, incoming => {
      const chunks: Buffer[] = [];
      let size = 0;
      const done = () => {
        try {
          const encoding = incoming.headers['content-encoding'];
          const raw = Buffer.concat(chunks);
          const unpack = encoding === 'gzip' ? gunzipSync : encoding === 'br' ? brotliDecompressSync : encoding === 'deflate' ? inflateSync : null;
          const body = unpack ? unpack(raw, { maxOutputLength: MAX_BYTES * 4 }) : raw;
          const received = new Headers();
          for (const name of ['content-type', 'location']) if (incoming.headers[name]) received.set(name, String(incoming.headers[name]));
          const status = incoming.statusCode ?? 0;
          resolve(new Response([204, 205, 304].includes(status) ? null : new Uint8Array(body), { status, headers: received }));
        } catch (error) {
          reject(error);
        }
      };
      incoming.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
        size += chunk.length;
        if (size >= MAX_BYTES) { done(); incoming.destroy(); }
      });
      incoming.on('end', done);
      incoming.on('error', reject);
    }).on('error', reject);
  });
}

/** La conexión; las pruebas la cambian por una falsa. */
export const network = { get };

export async function publicFetch(address: string, headers: Record<string, string>, signal: AbortSignal): Promise<{ response: Response; url: string }> {
  let url = new URL(address);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    checkTarget(url);
    const response = await network.get(url, headers, signal);
    const location = response.headers.get('location');
    if (![301, 302, 303, 307, 308].includes(response.status) || !location) return { response, url: url.href };
    url = new URL(location, url);
  }
  throw new Error('demasiadas redirecciones');
}
