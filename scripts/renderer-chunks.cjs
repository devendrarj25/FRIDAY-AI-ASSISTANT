/**
 * Stable vendor chunk groups for the desktop renderer bundle (vite.electron.config.ts).
 *
 * React and the router rarely change between releases, so the renderer cache keeps them and an update re-parses only
 * the application chunk. Only libraries the first screen already needs are grouped; the flow canvas and the other lazy
 * libraries stay in their own lazy chunks. Kept out of the vite config so that file holds no `test:` key (the stable
 * section contract forbids a test block there).
 */
"use strict";

const VENDOR_CHUNK_GROUPS = [
  { name: "vendor-react", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 30 },
  { name: "vendor-router", test: /node_modules[\\/]@tanstack[\\/]/, priority: 20 },
];

module.exports = { VENDOR_CHUNK_GROUPS };
