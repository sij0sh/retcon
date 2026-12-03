/**
 * Minimal CSV parser. Supports quoted fields with "" escapes.
 * opts.delimiter defaults to ","; opts.header (default true) maps rows to objects.
 */
export function parseCsv(text, opts = {}) {
  const delimiter = opts.delimiter ?? ",";
  const header = opts.header ?? true;
  const rows = [];
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    rows.push(splitRow(raw, delimiter));
  }
  if (!header) return rows;
  const [cols, ...body] = rows;
  return body.map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i] ?? ""])));
}

function splitRow(line, d) {
  const out = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === d) { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Serialise rows (arrays) to CSV text. */
export function toCsv(rows, opts = {}) {
  const d = opts.delimiter ?? ",";
  const esc = (v) => {
    const s = String(v ?? "");
    return /["\n\r]/.test(s) || s.includes(d) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(esc).join(d)).join("\n") + "\n";
}
