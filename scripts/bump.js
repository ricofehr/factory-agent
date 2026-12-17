// Writes a build's digest pin into an app's values file of the deployments
// repository: one line, the image tag, so that the bump guard there can see the
// whole change is a new pin. Required by build.yml's bump job.
'use strict';

const PIN = /^[0-9a-f]{40}@sha256:[0-9a-f]{64}$/;
const TAG_LINE = /^(\s+tag:\s*)(\S+)(\s*)$/;

// The file's text with its one tag line set to `pin`. Throws when the pin is
// malformed or the file has no tag line, or several.
function withPin(text, pin) {
  if (!PIN.test(pin)) throw new Error(`not a <sha>@sha256:<digest> pin: ${pin}`);
  const lines = text.split('\n');
  const at = lines.flatMap((line, i) => (TAG_LINE.test(line) ? [i] : []));
  if (at.length !== 1) throw new Error(`expected exactly one indented 'tag:' line, found ${at.length}`);
  lines[at[0]] = lines[at[0]].replace(TAG_LINE, `$1${pin}$3`);
  return lines.join('\n');
}

module.exports = { withPin, PIN };
