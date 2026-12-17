// Reads the stop reason of a Claude Code stream-json log: the subtype of its
// final result event, or "none". A run the model API ended reports "success"
// with is_error set: it reads "api-error <status> <type>" instead. Only fixed
// shapes come out, since the reason ends up in an issue comment.
'use strict';

const WORD = /^[a-z_]{1,40}$/;

function stopReason(text) {
  let reason = 'none';
  for (const line of text.trim().split('\n')) {
    let event;
    try {
      event = JSON.parse(line);
    } catch (e) {
      continue; // a partial line from a killed run
    }
    if (!event || event.type !== 'result') continue;
    reason = WORD.test(event.subtype || '') ? event.subtype : 'unknown';
    if (event.is_error && reason === 'success') {
      const status = Number.isInteger(event.api_error_status) ? event.api_error_status : 'unknown';
      const type = WORD.test(event.api_error_type || '') ? event.api_error_type : 'error';
      reason = `api-error ${status} ${type}`;
    }
  }
  return reason;
}

module.exports = { stopReason };

if (require.main === module) {
  const fs = require('node:fs');
  const file = process.argv[2];
  console.log(fs.existsSync(file) ? stopReason(fs.readFileSync(file, 'utf8')) : 'none');
}
