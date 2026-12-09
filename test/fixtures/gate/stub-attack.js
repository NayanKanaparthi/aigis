// Preload (node --require) used by the gate tests: replaces the `aigis attack` child process
// with a canned answer taken from $AIGIS_STUB_ATTACK = {code, stdout, hang?}. Everything else
// is spawned normally.
const cp = require('child_process');
const { EventEmitter } = require('events');
const real = cp.spawn;
cp.spawn = function (cmd, args, opts) {
  if (process.env.AIGIS_STUB_ATTACK && Array.isArray(args) && args.includes('attack')) {
    const spec = JSON.parse(process.env.AIGIS_STUB_ATTACK);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => {
      if (spec.spawnError) return child.emit('error', new Error(spec.spawnError));
      if (spec.stdout) child.stdout.emit('data', Buffer.from(spec.stdout));
      child.emit('close', spec.code);
    });
    return child;
  }
  return real.apply(this, arguments);
};
