/**
 * Scan email substrings without retrying an unbounded regex at each position.
 * @param {string} text
 * @returns {string}
 */
function maskEmails(text) {
  /** @type {string[]} */
  const parts = [];
  let cursor = 0;
  let unchanged = 0;
  while (cursor < text.length) {
    const start = cursor;
    while (isLocal(text.charAt(cursor))) cursor++;
    if (start === cursor) {
      cursor++;
      continue;
    }
    if (text.charAt(cursor) !== '@') continue;
    const end = emailEnd(text, cursor + 1);
    if (end === -1) {
      cursor++;
      continue;
    }
    parts.push(text.slice(unchanged, start), '[EMAIL]');
    unchanged = end;
    cursor = end;
  }
  parts.push(text.slice(unchanged));
  return parts.join('');
}

/** @param {string} char */
function isLocal(char) {
  return char.length === 1 && /[a-z0-9._%+-]/i.test(char);
}

/** @param {string} text @param {number} start */
function emailEnd(text, start) {
  let end = -1;
  let letters = -1;
  for (let cursor = start; cursor < text.length; cursor++) {
    const char = text.charAt(cursor);
    if (!/[a-z0-9.-]/i.test(char)) break;
    if (char === '.') letters = cursor > start ? 0 : -1;
    else if (letters >= 0 && /[a-z]/i.test(char)) letters++;
    else letters = -1;
    if (letters >= 2) end = cursor + 1;
  }
  return end;
}

exports.maskEmails = maskEmails;
