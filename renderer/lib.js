// Pure UI functions (no DOM), so they can be tested with Node.

const decode = (text) => {
  const spaced = text.replace(/\+/g, ' ');
  try {
    return decodeURIComponent(spaced);
  } catch {
    return spaced;
  }
};
// Encode what is needed, keeping characters that are harmless in a query readable.
const encode = (text) =>
  encodeURIComponent(text).replace(/%(3A|2F|2C|40|5B|5D)/gi, (c) => decodeURIComponent(c));

function splitUrl(url) {
  const hashAt = url.indexOf('#');
  const hash = hashAt < 0 ? '' : url.slice(hashAt);
  const rest = hashAt < 0 ? url : url.slice(0, hashAt);
  const queryAt = rest.indexOf('?');
  return {
    base: queryAt < 0 ? rest : rest.slice(0, queryAt),
    query: queryAt < 0 ? '' : rest.slice(queryAt + 1),
    hash,
  };
}

/** Table rows for a URL; keeps disabled rows, which are not part of it. */
export function paramsFromUrl(url, previous = []) {
  const active = splitUrl(url)
    .query.split('&')
    .filter(Boolean)
    .map((pair) => {
      const eq = pair.indexOf('=');
      return {
        on: true,
        key: decode(eq < 0 ? pair : pair.slice(0, eq)),
        value: eq < 0 ? '' : decode(pair.slice(eq + 1)),
      };
    });
  return [...active, ...previous.filter((p) => !p.on)];
}

export function urlWithParams(url, params) {
  const { base, hash } = splitUrl(url);
  const query = params
    .filter((p) => p.on && (p.key || p.value))
    .map((p) => `${encode(p.key)}=${encode(p.value)}`)
    .join('&');
  return base + (query ? `?${query}` : '') + hash;
}

const JSON_TOKEN =
  /("(?:\\.|[^"\\])*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|(true|false|null)|([{}[\],])/g;

/**
 * Indents JSON and returns [text, class] tokens. Works on the original text
 * instead of JSON.parse + stringify, which would round large numbers (ids).
 * Returns null if the text is not valid JSON.
 */
export function formatJson(text) {
  try {
    JSON.parse(text);
  } catch {
    return null;
  }
  const tokens = [];
  let depth = 0;
  let justOpened = false;
  const newline = () => tokens.push(['\n' + '  '.repeat(depth), '']);

  for (const [, string, colon, number, literal, punct] of text.matchAll(JSON_TOKEN)) {
    if (punct === '}' || punct === ']') {
      depth--;
      if (!justOpened) newline();
      tokens.push([punct, '']);
      justOpened = false;
      continue;
    }
    if (justOpened) newline();
    justOpened = false;
    if (punct === ',') {
      tokens.push([',', '']);
      newline();
    } else if (punct) {
      tokens.push([punct, '']);
      depth++;
      justOpened = true;
    } else if (string && colon) {
      tokens.push([string, 'key'], [': ', '']);
    } else if (string) tokens.push([string, 'string']);
    else if (number) tokens.push([number, 'number']);
    else tokens.push([literal, 'literal']);
  }
  return tokens;
}

export function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatTime(ms) {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(2)} s`;
}

const EXTENSIONS = [
  [/json/, 'json'], [/html/, 'html'], [/svg/, 'svg'], [/xml/, 'xml'], [/csv/, 'csv'],
  [/javascript/, 'js'], [/css/, 'css'], [/png/, 'png'], [/jpe?g/, 'jpg'], [/gif/, 'gif'],
  [/webp/, 'webp'], [/pdf/, 'pdf'], [/zip/, 'zip'], [/^text\//, 'txt'],
];
export function extensionFor(contentType) {
  return EXTENSIONS.find(([pattern]) => pattern.test(contentType))?.[1] ?? 'bin';
}
