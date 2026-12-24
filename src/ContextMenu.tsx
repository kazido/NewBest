import { Icon, type IconName } from "./Icon";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

export interface MenuItem {
  label: string;
  icon?: IconName;
  onClick: () => void;
  /** Draw a thin line above this item. */
  divider?: boolean;
  /** Shown in red, for things that delete. */
  danger?: boolean;
  /** The keyboard shortcut that does the same, shown faintly on the right. */
  hint?: string;
  /** A small dot after the label: something there wants a look. */
  dot?: boolean;
  /** There, but not yet or not now. */
  disabled?: boolean;
}

/** A button in a row of icons along the top. Its label is its tooltip and accessible name. */
export interface MenuIcon {
  label: string;
  icon?: IconName;
  /** A dot of this colour in place of an icon. */
  swatch?: string;
  onClick: () => void;
  on?: boolean;
}

/** A small switch. Flipping it leaves the menu open. */
export interface MenuSwitch {
  label: string;
  hint: string;
  on: boolean;
  onChange: (on: boolean) => Promise<void>;
}

export interface MenuSpec {
  icons?: MenuIcon[];
  /** Further rows of icons, each a choice of one. */
  choices?: MenuIcon[][];
  switches?: MenuSwitch[];
  items: MenuItem[];
}

function Switch({ item }: { item: MenuSwitch }) {
  const [on, setOn] = useState(item.on);
  const [busy, setBusy] = useState(false);
  return (
    <button
      className="menu-switch"
      role="menuitemcheckbox"
      aria-checked={on}
      title={item.hint}
      onClick={() => {
        if (busy) return;
        setBusy(true);
        setOn(!on);
        item
          .onChange(!on)
          .catch(() => setOn(on))
          .finally(() => setBusy(false));
      }}
    >
      {item.label}
      <span className="menu-knob" />
    </button>
  );
}

/** Arrows move between the menu's buttons; other keys stay in the menu. */
function menuKeys(e: React.KeyboardEvent<HTMLDivElement>) {
  if (e.key === "Escape") return;
  e.stopPropagation();
  const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const step =
    e.key === "ArrowDown" || e.key === "ArrowRight" || (e.key === "Tab" && !e.shiftKey)
      ? 1
      : e.key === "ArrowUp" || e.key === "ArrowLeft" || e.key === "Tab"
        ? -1
        : 0;
  const next = e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1 : null;
  if (!step && next === null) return;
  e.preventDefault();
  const from = at < 0 && step < 0 ? 0 : at;
  buttons[next ?? (from + step + buttons.length) % buttons.length]?.focus();
}

/** Where to open it: a right-click, or a point picked by a button. */
type MenuPoint = Pick<React.MouseEvent, "preventDefault" | "stopPropagation" | "clientX" | "clientY">;
type ShowMenu = (e: MenuPoint, menu: MenuItem[] | MenuSpec) => void;
const MenuContext = createContext<ShowMenu>(() => {});
export const useMenu = () => useContext(MenuContext);

/** ClipDeck's own right-click menu. The browser menu is switched off everywhere except text boxes. */
export function MenuProvider({ children }: { children: React.ReactNode }) {
  const [menu, setMenu] = useState<(MenuSpec & { x: number; y: number; id: number }) | null>(null);
  const opened = useRef(0);
  /** What had the keyboard before the menu took it. */
  const before = useRef<HTMLElement | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const openRef = useRef(false);
  openRef.current = menu !== null;

  const close = useCallback(() => {
    setMenu(null);
    before.current?.focus({ preventScroll: true });
  }, []);

  const show = useCallback<ShowMenu>((e, spec) => {
    e.preventDefault();
    e.stopPropagation();
    if (!openRef.current) before.current = document.activeElement as HTMLElement | null;
    setMenu({ ...(Array.isArray(spec) ? { items: spec } : spec), x: e.clientX, y: e.clientY, id: ++opened.current });
  }, []);

  useEffect(() => {
    const off = (e: MouseEvent) => {
      const t = e.target;
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) return;
      e.preventDefault();
    };
    const blurred = () => setMenu(null);
    // While the menu is open, Escape only closes it (not also going up a folder).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !openRef.current) return;
      e.preventDefault();
      close();
    };
    window.addEventListener("contextmenu", off);
    window.addEventListener("blur", blurred);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("contextmenu", off);
      window.removeEventListener("blur", blurred);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [close]);

  // Keep the menu inside the window.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!menu || !el) return;
    el.style.left = `${Math.max(6, Math.min(menu.x, window.innerWidth - el.offsetWidth - 6))}px`;
    el.style.top = `${Math.max(6, Math.min(menu.y, window.innerHeight - el.offsetHeight - 6))}px`;
    // The menu itself, so nothing looks picked until an arrow key.
    el.focus({ preventScroll: true });
  }, [menu]);

  return (
    <MenuContext.Provider value={show}>
      {children}
      {menu && (
        <>
          <div className="menu-back" onMouseDown={close} onContextMenu={(e) => e.preventDefault()} />
          {/* Keyed so opening another menu starts its switches afresh. */}
          <div className="menu" role="menu" tabIndex={-1} key={menu.id} ref={ref} style={{ left: menu.x, top: menu.y }} onKeyDown={menuKeys}>
            {[menu.icons, ...(menu.choices ?? [])].map(
              (row, at) =>
                row && (
                  <div className="menu-icons" key={at}>
                    {row.map((item) => (
                      <button
                        key={item.label}
                        className={item.icon === "star" ? "star-item" : undefined}
                        title={item.label}
                        aria-label={item.label}
                        aria-pressed={item.on}
                        onClick={() => {
                          close();
                          item.onClick();
                        }}
                      >
                        {item.icon ? <Icon name={item.icon} filled={item.on && item.icon === "star"} /> : <i className="menu-swatch" style={{ background: item.swatch }} />}
                      </button>
                    ))}
                  </div>
                ),
            )}
            {!!menu.switches?.length && (
              <div className="menu-switches">
                {menu.switches.map((item) => (
                  <Switch key={item.label} item={item} />
                ))}
              </div>
            )}
            {menu.items.map((item, i) => (
              <div key={item.label} className="menu-item">
                {(item.divider || (i === 0 && (menu.icons || menu.choices || menu.switches?.length))) && <hr />}
                <button
                  role="menuitem"
                  className={item.danger ? "danger-item" : undefined}
                  disabled={item.disabled}
                  onClick={() => {
                    close();
                    item.onClick();
                  }}
                >
                  {item.icon && <Icon name={item.icon} />}
                  {item.label}
                  {item.dot && <span className="menu-dot" />}
                  {item.hint && <kbd className="menu-hint">{item.hint}</kbd>}
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </MenuContext.Provider>
  );
}
