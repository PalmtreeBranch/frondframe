#!/usr/bin/env node
// Runs on old versions of Node too, so that they get a sentence instead of a stack trace.
const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);

if (major < 20 || (major === 20 && minor < 19) || major === 21) {
  console.error(`FrondFrame needs Node 20.19 or newer, or 22 and later. This is ${process.versions.node}. Get a current one at https://nodejs.org`);
  process.exitCode = 1;
} else {
  const { run } = await import("./commands.ts");
  // Nobody reads the output any more, as with "| head -1". Other tools end with this code then, too.
  process.stdout.on("error", () => process.exit(141));
  // Leaving this way also ends the browser.
  for (const [signal, code] of Object.entries({ SIGHUP: 129, SIGINT: 130, SIGTERM: 143 })) process.once(signal, () => process.exit(code));
  process.exitCode = await run(process.argv.slice(2));
}
