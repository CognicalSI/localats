import en from "./en.json";

type Messages = typeof en;
type Loader = () => Promise<{ default: Messages }>;
const dictionaries: Record<string, Loader> = import.meta.glob<{ default: Messages }>("./*.json");
const key = "localats-ui-locale";
const preferred = new URLSearchParams(location.search).get("lang");
let saved = "";
try { saved = localStorage.getItem(key) ?? ""; } catch {}
let locale = "en";
let messages = en;

export async function initLocale() {
  const candidates = [preferred, saved, ...navigator.languages].filter(Boolean);
  for (const candidate of candidates) {
    const base = candidate!.toLowerCase().split("-")[0];
    if (base === "en") break;
    const load = dictionaries[`./${base}.json`];
    if (!load) continue;
    try {
      messages = { ...en, ...(await load()).default };
      locale = base;
      break;
    } catch { /* Keep looking for an available dictionary. */ }
  }
  document.documentElement.lang = locale;
  document.documentElement.dir = ["ar", "fa", "he", "ur"].includes(locale) ? "rtl" : "ltr";
  try { localStorage.setItem(key, locale); } catch {}
  for (const element of document.querySelectorAll<HTMLElement>("[data-ui]")) {
    element.textContent = text(element.dataset.ui as MessageKey);
  }
}

export type MessageKey = keyof Messages;
export const text = (key: MessageKey) => messages[key];
/** Replaces `{name}` placeholders in a message with the given, already formatted values. */
export const format = (key: MessageKey, values: Record<string, string | number>) =>
  messages[key].replace(/\{(\w+)\}/g, (match, name: string) => name in values ? String(values[name]) : match);
export const formatNumber = (value: number) => new Intl.NumberFormat(locale).format(value);
export const formatPercent = (value: number) => new Intl.NumberFormat(locale, { style: "percent" }).format(value / 100);
export const formatSize = (bytes: number) => new Intl.NumberFormat(locale, { style: "unit", unit: "megabyte", maximumFractionDigits: 2 }).format(bytes / 1_000_000);
