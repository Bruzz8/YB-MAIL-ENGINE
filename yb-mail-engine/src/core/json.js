// Mailjet's MessageID values are integers larger than JavaScript can represent exactly (> 2^53).
// Parsing them as numbers silently changes the digits, which would break matching delivery events to messages.
// This parser keeps any large integer under an id-like key as an exact string.
const BIG_ID = /("(?:MessageID|ID|MessageId|messageID)"\s*:\s*)(-?\d{15,})(?=\s*[,}\]])/g;

export function parseJsonKeepIds(text) {
  return JSON.parse(String(text).replace(BIG_ID, '$1"$2"'));
}
