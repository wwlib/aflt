'use strict';

const { superviseHeadlessSession } = require('../supervise-headless');

const id = process.argv[2];
if (!id) process.exit(2);
superviseHeadlessSession(id, { quietStderr: true })
  .then(({ code }) => {
    process.exitCode = code || 0;
  })
  .catch((err) => {
    process.stderr.write(String(err && err.message ? err.message : err) + '\n');
    process.exitCode = 1;
  });