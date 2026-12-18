// A page for a test, or as much of one as concerns the world's list of nodes: a small web server on loopback
// that has a world.json beside it, which the test changes as it goes.

import { createServer } from 'node:http';

/** A world file that lists these nodes. */
export const listOf = (nodes, page) => JSON.stringify({ ...(page ? { page } : {}), nodes: nodes.map(({ id, url }) => ({ id, url })) });

/**
 * Serves `body` as world.json until the test is over. What this gives has the address of the `page` and of its
 * list, `url`; `body`, `status` and `headers` of the answer, which a test may change; `answer`, which a test may
 * set to answer by itself; and `asked`, how often the list was asked for.
 */
export async function servePage(t, body) {
  const served = { body, status: 200, headers: {}, answer: undefined, asked: 0 };
  const server = createServer((request, response) => {
    // A local tool probes loopback ports with a plain GET and publishes those that answer. Its probes get no answer.
    if (request.headers['user-agent'] === 'devhub') return request.socket.destroy();
    if (request.url !== '/world.json') return response.writeHead(404).end();
    served.asked += 1;
    if (served.answer) return served.answer(response);
    response.writeHead(served.status, { 'Content-Type': 'application/json', ...served.headers }).end(served.body);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  served.page = `http://127.0.0.1:${server.address().port}/`;
  served.url = `${served.page}world.json`;
  return served;
}
