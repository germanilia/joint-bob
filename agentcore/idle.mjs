// The supervisor wants an app to keep running; in a microVM there is none, so this only waits.
setInterval(() => {}, 1 << 30);
