// A loopback port for a test that must name a port before something listens on it: the code under test binds it
// itself, or a test checks what happens while nothing answers there.
//
// Picking a free port and letting it go races: by the time it is bound again another test's server, or an outgoing
// connection (Linux hands the even port after a picked one to the next connect), may hold it, and that fails with
// EADDRINUSE or answers in its place. So the port is held instead: a socket the system bound to a port of its choosing
// (port 0), not listening. While it is held a connection to it is refused, as to a free port, and the system hands it
// to no one else, neither another bind to port 0 nor an outgoing connection.
//
// - `listen(server)` makes a server of this process listen on the held socket itself: on every platform.
// - `handOver()` lets other code bind the port by its number (a child process, or a module that listens on the port it
//   was given). On Linux the hold stays until `close()`: Node binds with SO_REUSEADDR, which Linux lets share a port
//   with a socket that does not listen, so the port is never free in between. Elsewhere (macOS lets no two sockets bind
//   one address and port) it lets go of the port, which races as above: CI runs on Linux.
// - `close()` lets it go. Call it in `t.after`.
const { TCP, constants } = process.binding('tcp_wrap');

const SHARES_WITH_A_LISTENER = process.platform === 'linux';

/** @returns {{port: number, listen: (server: import('node:net').Server) => Promise<number>, handOver: () => number, close: () => void}} */
export function holdPort() {
  let handle = new TCP(constants.SERVER);
  const failed = handle.bind('127.0.0.1', 0);
  if (failed) throw new Error(`holdPort: bind failed (${failed})`);
  const address = {};
  handle.getsockname(address);
  const close = () => {
    if (!handle) return;
    handle.close();
    handle = null;
  };
  return {
    port: address.port,
    listen(server) {
      if (!handle) throw new Error('holdPort: the port was already let go');
      const own = handle;
      handle = null;
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen({ _handle: own }, () => {
          server.off('error', reject);
          resolve(address.port);
        });
      });
    },
    handOver() {
      if (!SHARES_WITH_A_LISTENER) close();
      return address.port;
    },
    close,
  };
}
