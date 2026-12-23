import { text, type MessageKey } from "../i18n";
import { make } from "./dom";

export type ShortcutId = "run" | "new" | "open" | "save" | "next" | "previous" | "layout" | "model" | "theme" | "restore" | "help";
type Group = "check" | "report" | "workspace";

interface Shortcut {
  id: ShortcutId;
  group: Group;
  label: MessageKey;
  /** Keycaps as shown to people. */
  keys: readonly string[];
  /** Value for aria-keyshortcuts. */
  aria: string;
  /** KeyboardEvent.key to match; letters are lowercase. */
  key: string;
  /** Needs ⌘ on a Mac or Ctrl elsewhere. Everything else is a single-key shortcut. */
  mod?: boolean;
  /** Fires again while the key is held. */
  repeat?: boolean;
}

/** Rows on the shortcuts page that describe pointer or focus gestures rather than bound keys. */
interface Gesture {
  group: Group;
  label: MessageKey;
  keys?: readonly string[];
  description?: MessageKey;
}

const mac = /Mac|iPhone|iPad/.test(navigator.platform);
const mod = mac ? "⌘" : "Ctrl";
const modAria = mac ? "Meta" : "Control";
const storageKey = "localats-single-keys";

const shortcuts: readonly Shortcut[] = [
  { id: "run", group: "check", label: "shortcutRun", keys: [mod, "↵"], aria: `${modAria}+Enter`, key: "enter", mod: true },
  { id: "new", group: "check", label: "shortcutNew", keys: ["N"], aria: "N", key: "n" },
  { id: "open", group: "check", label: "shortcutOpen", keys: [mod, "O"], aria: `${modAria}+O`, key: "o", mod: true },
  { id: "save", group: "report", label: "shortcutSave", keys: [mod, "S"], aria: `${modAria}+S`, key: "s", mod: true },
  { id: "next", group: "report", label: "shortcutNext", keys: ["J"], aria: "J", key: "j", repeat: true },
  { id: "previous", group: "report", label: "shortcutPrevious", keys: ["K"], aria: "K", key: "k", repeat: true },
  { id: "layout", group: "workspace", label: "shortcutLayout", keys: ["L"], aria: "L", key: "l" },
  { id: "model", group: "workspace", label: "shortcutModel", keys: ["M"], aria: "M", key: "m" },
  { id: "theme", group: "workspace", label: "shortcutTheme", keys: ["T"], aria: "T", key: "t" },
  { id: "restore", group: "workspace", label: "shortcutEscape", keys: ["Esc"], aria: "Escape", key: "Escape" },
  { id: "help", group: "workspace", label: "shortcutHelp", keys: ["?"], aria: "?", key: "?" },
];
const gestures: readonly Gesture[] = [
  { group: "workspace", label: "shortcutResize", keys: ["←", "→", "↑", "↓"] },
  { group: "workspace", label: "shortcutReset", description: "doubleClick" },
];
const groups: readonly [Group, MessageKey][] = [
  ["check", "shortcutGroupCheck"],
  ["report", "shortcutGroupReport"],
  ["workspace", "shortcutGroupWorkspace"],
];

const byId = (id: string | undefined) => shortcuts.find((shortcut) => shortcut.id === id);
/** Escape is a standard key rather than a character shortcut, so turning character keys off leaves it alone. */
const isSingle = (shortcut: Shortcut) => !shortcut.mod && shortcut.key !== "Escape";

let singleKeys = true;
try { singleKeys = localStorage.getItem(storageKey) !== "off"; } catch {}

function applySingleKeys() {
  document.documentElement.dataset.singleKeys = singleKeys ? "on" : "off";
}

const editable = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || /^(?:INPUT|SELECT|TEXTAREA)$/.test(target.tagName));

/** The keys for a shortcut as one label, or nothing when that shortcut is turned off. */
export function shortcutLabel(id: string | undefined) {
  const shortcut = byId(id);
  if (!shortcut || (isSingle(shortcut) && !singleKeys)) return "";
  return shortcut.keys.join(mac ? "" : "+");
}

/** Fills every inline key hint and announces each control's shortcut to assistive technology. */
export function renderShortcutHints() {
  applySingleKeys();
  for (const element of document.querySelectorAll<HTMLElement>("[data-shortcut]")) {
    const shortcut = byId(element.dataset.shortcut);
    if (!shortcut) continue;
    if (element.tagName === "KBD") {
      element.textContent = shortcut.keys.join(mac ? "" : "+");
      element.toggleAttribute("data-single", isSingle(shortcut));
    } else if (!isSingle(shortcut) || singleKeys) {
      element.setAttribute("aria-keyshortcuts", shortcut.aria);
    } else {
      element.removeAttribute("aria-keyshortcuts");
    }
  }
}

/** Lists every shortcut by group and wires the switch that turns single-key shortcuts on or off. */
export function renderShortcutPage(container: HTMLElement, toggle: HTMLInputElement) {
  container.replaceChildren(...groups.map(([group, title]) => {
    const section = make("section", "", "shortcut-group");
    const list = make("dl", "", "shortcut-list");
    const rows: Gesture[] = [...shortcuts.filter((shortcut) => shortcut.group === group), ...gestures.filter((gesture) => gesture.group === group)];
    for (const row of rows) {
      const item = make("div");
      const shortcut = byId((row as Shortcut).id);
      item.toggleAttribute("data-single", !!shortcut && isSingle(shortcut));
      const keys = make("dd");
      if (row.keys) keys.append(...row.keys.map((key) => make("kbd", key)));
      else if (row.description) keys.textContent = text(row.description);
      item.append(make("dt", text(row.label)), keys);
      list.append(item);
    }
    section.append(make("h3", text(title)), list);
    return section;
  }));
  toggle.checked = singleKeys;
  toggle.addEventListener("change", () => {
    singleKeys = toggle.checked;
    try {
      if (singleKeys) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, "off");
    } catch {}
    renderShortcutHints();
  });
}

type Actions = Partial<Record<ShortcutId, () => boolean | void>>;

/** Routes key presses to actions. An action that returns false leaves the browser's own behaviour in place. */
export function bindShortcuts(actions: Actions) {
  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing || document.querySelector("dialog:modal")) return;
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
    const shortcut = shortcuts.find((candidate) => {
      if (!actions[candidate.id]) return false;
      if (candidate.mod) return (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === candidate.key;
      return plain && event.key === candidate.key && singleKeys && !editable(event.target);
    });
    if (!shortcut) return;
    if (event.repeat && !shortcut.repeat) {
      event.preventDefault();
      return;
    }
    if (actions[shortcut.id]!() !== false) event.preventDefault();
  });
}
