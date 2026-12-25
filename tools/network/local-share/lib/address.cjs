// FRIDAY · tools/network/local-share · lib/address
//
// Picks the one home-network address of this PC to share on: a private IPv4 address of a real adapter, the one the
// PC itself uses for its traffic when that is known. Never "every address", never loopback, never a VPN or a virtual
// machine's network.
"use strict";

const dgram = require("node:dgram");
const os = require("node:os");

/** RFC 1918 only: 10/8, 172.16/12 and 192.168/16. */
function isHome(ip) {
  const parts = String(ip || "")
    .split(".")
    .map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255))
    return false;
  const [a, b] = parts;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

const VIRTUAL =
  /vethernet|virtual|vmware|vbox|hyper-v|wsl|docker|br-|veth|tailscale|zerotier|wireguard|vpn|cloudflare|\bwarp\b|mullvad|surfshark|windscribe|anyconnect|globalprotect|fortinet|\btap\b|\btun\d*\b|utun|nordlynx|hamachi|bluetooth/i;

/** The address Windows would send from. A connected UDP socket only asks the route table: no packet leaves. */
function routeAddress() {
  return new Promise((resolve) => {
    const socket = dgram.createSocket("udp4");
    const done = (value) => {
      try {
        socket.close();
      } catch {
        /* never opened */
      }
      resolve(value);
    };
    socket.once("error", () => done(null));
    try {
      socket.connect(9, "192.0.2.1", () => done(socket.address().address));
    } catch {
      done(null);
    }
  });
}

/** `{ address, adapter }`, or null when this PC is on no home network. */
function choose(interfaces, preferred, allowed = isHome) {
  const rows = [];
  for (const [adapter, list] of Object.entries(interfaces || {}))
    for (const row of list || [])
      if (
        (row.family === "IPv4" || row.family === 4) &&
        !row.internal &&
        allowed(row.address) &&
        !VIRTUAL.test(adapter)
      )
        rows.push({ address: row.address, adapter });
  return rows.find((row) => row.address === preferred) || rows[0] || null;
}

async function find(deps = {}) {
  const interfaces = deps.interfaces ? deps.interfaces() : os.networkInterfaces();
  const preferred = await (deps.routeAddress || routeAddress)();
  return choose(interfaces, preferred, deps.isHome);
}

module.exports = { find, choose, isHome };
