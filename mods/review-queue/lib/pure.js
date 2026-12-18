export const COLOR = { bad: "#ff5f5f", good: "#6fcf8f", open: "#5fd75f", warn: "#d9b36c" };

export function mergeSnap(old, neu) {
  if (!old) return neu;
  const keep = (list, prev) => {
    const m = new Map((prev ?? []).map((r) => [r.key, r]));
    return list.map((r) => {
      const o = m.get(r.key);
      return !r.resolved && o?.resolved ? { ...o, openedAt: r.openedAt, channel: r.channel } : r;
    });
  };
  return { ...neu, others: keep(neu.others, old.others), mine: keep(neu.mine, old.mine) };
}

export const rel = (secs) => {
  if (!Number.isFinite(secs)) return "";
  if (secs < 3600) return `${Math.max(1, Math.round(secs / 60))}m`;
  if (secs < 86400) return `${Math.round(secs / 3600)}h`;
  return `${Math.round(secs / 86400)}d`;
};

export const ageOf = (epochSec) => rel(Date.now() / 1000 - epochSec);

export const agoOf = (iso) => (iso ? rel((Date.now() - Date.parse(iso)) / 1000) : "");

export const hueOf = (key) => {
  let h = 2166136261;
  for (const c of String(key)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return ((h >>> 0) * 137.508) % 360;
};

export const hslHex = (h, sat, lig) => {
  const a = sat * Math.min(lig, 1 - lig);
  const f = (n) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (lig - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
};

export const initials = (name) => {
  const parts = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  const pick = (w) => ([...w].find((c) => /[\p{L}\p{N}]/u.test(c)) ?? "").toUpperCase();
  return (parts.length > 1 ? pick(parts[0]) + pick(parts[parts.length - 1]) : pick(parts[0] ?? "")) || "?";
};

export const threadsOf = (r) => {
  const total = r.threads ?? 0;
  const open = r.unresolved ?? 0;
  return { total, open, text: `${total - open}/${total}`, color: open > 0 ? COLOR.warn : COLOR.good };
};
