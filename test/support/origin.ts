/** How tests talk to a server. */
const send = globalThis.fetch;

globalThis.fetch = (input, init) => {
  const request = new Request(input, init);
  // It takes changes from its own page only; tests that call the API stand for that page.
  if (!["GET", "HEAD"].includes(request.method) && !request.headers.has("origin")) {
    request.headers.set("origin", new URL(request.url).origin);
  }
  // Waiting for a program stops this process and the server in it. On a busy computer that takes so
  // long that the server gives up the connection, right when the next request wants to use it again.
  request.headers.set("connection", "close");
  return send(request);
};
