import { useMenu, type MenuItem, type MenuSwitch } from "./ContextMenu";

/**
 * A level page's settings button, top right. It opens the same menu as a
 * right-click on a clip: switches first, then the actions.
 */
export function GdLevelMenu({ switches, items, dot }: { switches: MenuSwitch[]; items: MenuItem[]; dot: boolean }) {
  const menu = useMenu();
  return (
    <button
      className="gd-tool gd-settings"
      aria-haspopup="menu"
      aria-label="Level settings"
      title="Level settings"
      onClick={(e) => {
        // Under the button, also when it was pressed with the keyboard.
        const at = e.currentTarget.getBoundingClientRect();
        menu(
          { preventDefault: () => e.preventDefault(), stopPropagation: () => e.stopPropagation(), clientX: at.right, clientY: at.bottom + 6 },
          { switches, items },
        );
      }}
    >
      <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" />
      </svg>
      {dot && <span className="gd-maybe" role="img" aria-label="Possible copies to check" />}
    </button>
  );
}
