// Only inspect supplied text. Never enumerate environment variables or store
// matched values. Keep the replacement constant across retries and cache hits.
export const mask = "[REDACTED]";
const keyName = /^(?:[a-z0-9]+[_-])*(?:api[_-]?key|access[_-]?key(?:[_-]?id)?|private[_-]?key|secret(?:[_-]?(?:key|access[_-]?key))?|password|passwd|passphrase|token|authorization|cookie|set-cookie|credential(?:s)?|clientSecret|accessToken|refreshToken|authToken|databaseUrl|connection[_-]?string)$/i;
const assignment = /(\b(?:[a-z0-9]+[_-]){0,8}(?:api[_-]?key|access[_-]?key(?:[_-]?id)?|private[_-]?key|secret(?:[_-]?(?:key|access[_-]?key))?|password|passwd|passphrase|token|clientSecret|accessToken|refreshToken|authToken|databaseUrl|session[_-]?token|connection[_-]?string)\b["']?[ \t]*(?::|=(?!=|>))[ \t]*|--(?:api-key|password|token|secret)[ \t]+)("(?:\\.|[^"\\\r\n])*"|'[^'\r\n]*'|[^\s,;'"`<>{}&]+)/gi;
const privateKey = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----|$)/g;
const token = /\b(?:sk-(?:[a-z]+-)?[a-z0-9_-]{16,}|(?:gh[pousr]_|github_pat_|glpat-|xox[baprs]-|npm_|hf_|sk_live_|rk_live_|sk_test_|whsec_|AIza|pypi-|gsk_|sb_secret_)[a-z0-9_.-]{12,}|(?:AKIA|ASIA)[A-Z0-9]{16}|eyJ[a-z0-9_-]{6,}\.[a-z0-9_-]+\.[a-z0-9_-]{6,})/gi;
const auth = /(\bBearer[ \t]+)[a-z0-9._~+\/=-]{8,}/gi;
const header = /(\b(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token)["']?[ \t]*[:=][ \t]*)("(?:\\.|[^"\\\r\n])*"|'[^'\r\n]*'|[^\r\n'"]+)/gi;
const credentials = /(\b[a-z][a-z0-9+.-]{0,20}:\/\/)[^/@\s"'<>]+@/gi;
const query = /([?&](?:access_token|token|key|api[_-]?key|sig|signature|x-amz-signature|x-goog-signature|client_secret)=)[^&\s"'<>#]+/gi;
const reference = /^(?:\$\{?[A-Z_][A-Z_0-9]*\}?|(?:process\.env|os\.environ)\.[A-Z0-9_]+|\[REDACTED\]|null|true|false)$/;
function replaceValue(match, prefix, value) {
  const quote = value[0] === '"' || value[0] === "'" ? value[0] : "";
  const bare = quote ? value.slice(1,-1) : value;
  return !bare || reference.test(bare) ? match : prefix + quote + mask + quote;
}

export function redactText(text) {
  if (typeof text !== "string" || !text) return text;
  return text.replace(privateKey,mask)
    .replace(credentials,"$1" + mask + "@")
    .replace(query,"$1" + mask)
    .replace(header,replaceValue)
    .replace(auth,"$1" + mask)
    .replace(assignment,replaceValue)
    .replace(token,mask);
}

// Protocol signatures and binary attachments are opaque. Preserve object
// identity for untouched branches, including provider-specific non-JSON data.
const opaque = new Set(["thoughtSignature","thinkingSignature","textSignature","encrypted_content","native","providerMetadata"]);
function isSignedThinking(v) {
  return !Array.isArray(v) && v.type === "thinking" && Boolean(
    (typeof v.thinkingSignature === "string" && v.thinkingSignature) ||
    (typeof v.signature === "string" && v.signature) ||
    (typeof v.thoughtSignature === "string" && v.thoughtSignature)
  );
}
export function redact(value) {
  const visiting = new WeakSet();
  function walk(v, name, depth) {
    if (typeof v === "string") {
      if (keyName.test(name) && v && !reference.test(v)) return mask;
      if (name === "arguments" && depth < 80 && /^\s*[\[{]/.test(v)) {
        try {
          const parsed = JSON.parse(v);
          const clean = walk(parsed,"",depth+1);
          return parsed === clean ? v : JSON.stringify(clean);
        } catch { /* Partial JSON may still contain recognizable text. */ }
      }
      return redactText(v);
    }
    if (!v || typeof v !== "object" || ArrayBuffer.isView(v)) return v;
    if (isSignedThinking(v)) return v;
    if (visiting.has(v) || depth > 80) return mask;
    visiting.add(v);
    let copy;
    for (const k of Object.keys(v)) {
      if (opaque.has(k) || (k === "signature" && v.type === "thinking") || (k === "data" && (v.type === "image" || v.type === "base64" || v.mimeType))) continue;
      const clean = walk(v[k],k,depth+1);
      if (clean === v[k]) continue;
      copy ??= Array.isArray(v) ? v.slice() : { ...v };
      Object.defineProperty(copy,k,{ value: clean, enumerable:true, writable:true, configurable:true });
    }
    visiting.delete(v);
    return copy ?? v;
  }
  return walk(value,"",0);
}
