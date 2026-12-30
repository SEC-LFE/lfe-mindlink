// multipart.js — minimal multipart/form-data parser (issue #53). No dependencies.
// Parses a fully-buffered body; the caller enforces the size limit.

/** @returns {{name: string, filename: string|null, contentType: string|null, data: Buffer}[]} */
export function parseMultipart(buf, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType ?? "");
  if (!m) throw new Error("Expected multipart/form-data with a boundary");
  const delim = Buffer.from("--" + (m[1] ?? m[2]).trim());
  const parts = [];
  let pos = buf.indexOf(delim);
  while (pos !== -1) {
    const next = buf.indexOf(delim, pos + delim.length);
    if (next === -1) break;
    // Between delimiters: CRLF, headers, CRLF CRLF, body, CRLF.
    let part = buf.subarray(pos + delim.length, next);
    if (part.subarray(0, 2).toString() === "--") break;
    part = part.subarray(2, part.length - 2);
    const headEnd = part.indexOf("\r\n\r\n");
    if (headEnd !== -1) {
      const head = part.subarray(0, headEnd).toString("utf8");
      const name = /\bname="([^"]*)"/i.exec(head)?.[1];
      if (name !== undefined) {
        parts.push({
          name,
          filename: /\bfilename="([^"]*)"/i.exec(head)?.[1] ?? null,
          contentType: /^content-type:\s*([^\r\n]+)/im.exec(head)?.[1]?.trim() ?? null,
          data: part.subarray(headEnd + 4),
        });
      }
    }
    pos = next;
  }
  return parts;
}
