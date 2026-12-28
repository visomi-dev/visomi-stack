const dns = require('node:dns');
const { syncBuiltinESMExports } = require('node:module');

const names = ['site', 'auth', 'app', 'vault'];
const hosts = new Set(['stack.localhost', ...names.map((name) => `${name}.stack.localhost`)]);
const loopback = (hostname) => (hosts.has(hostname) ? '127.0.0.1' : hostname);

// Browser-context API requests run in Node, separately from the browser resolver.
const lookup = dns.lookup;
const lookupPromise = dns.promises.lookup;

dns.lookup = (hostname, ...args) => lookup(loopback(hostname), ...args);
dns.promises.lookup = (hostname, ...args) => lookupPromise(loopback(hostname), ...args);
syncBuiltinESMExports();

exports.localWebOrigins = (port) => ({
  SITE_ORIGIN: `http://site.stack.localhost:${port}`,
  AUTH_ORIGIN: `http://auth.stack.localhost:${port}`,
  APP_ORIGIN: `http://app.stack.localhost:${port}`,
  VAULT_ORIGIN: `http://vault.stack.localhost:${port}`,
});

exports.localSingleWebOrigin = (port) => ({
  SITE_ORIGIN: `http://stack.localhost:${port}`,
});

exports.defaultLocalWebOrigin = (port, environment) =>
  ['SITE_ORIGIN', 'AUTH_ORIGIN', 'APP_ORIGIN', 'VAULT_ORIGIN'].some((name) => environment[name]?.trim())
    ? {}
    : exports.localSingleWebOrigin(port);
