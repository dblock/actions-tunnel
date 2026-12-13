// The lines of the demo socket service. A client says `hello <system>`, and the answer repeats the line and lists the
// systems that have said hello to the server so far.
export function reply(line, clients) {
  return `echo: ${line} (clients: ${[...clients].sort().join(', ')})`;
}

// The systems that an answer lists, or an empty list for an answer that is not one.
export function clientsOf(answer) {
  const listed = /\(clients: ([^)]*)\)$/.exec(answer);
  return listed?.[1] ? listed[1].split(', ') : [];
}
