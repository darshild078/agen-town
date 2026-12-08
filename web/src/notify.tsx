// A desktop notification when something new waits on you and the dashboard is not in front.
import { useEffect, useRef, useState } from "react";

const KEY = "village.notify";

export function NotifyButton({ count, loaded }: { count: number; loaded: boolean }) {
  const [on, setOn] = useState(() => localStorage.getItem(KEY) === "on" && window.Notification?.permission === "granted");
  const [blocked, setBlocked] = useState(false);
  const before = useRef<number | null>(null);

  useEffect(() => {
    if (!loaded) return;
    if (on && before.current !== null && count > before.current && !document.hasFocus()) {
      const note = new Notification("AGENTOWN needs you", {
        body: `${count} decision${count === 1 ? "" : "s"} waiting.`,
        tag: "agentown",
      });
      note.onclick = () => window.focus();
    }
    before.current = count;
  }, [count, loaded, on]);

  if (!window.Notification) return null;
  const toggle = async () => {
    // The browser asks for permission only from a click, and only the owner can answer it.
    const next = !on && (await Notification.requestPermission()) === "granted";
    setBlocked(!on && !next);
    setOn(next);
    localStorage.setItem(KEY, next ? "on" : "off");
  };
  return (
    <button
      type="button"
      className="icon"
      aria-pressed={on}
      onClick={toggle}
      title={blocked ? "Notifications are blocked in your browser's site settings" : on ? "Desktop notifications on" : "Notify me when something needs me"}
      aria-label="Desktop notifications"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6 17V10a6 6 0 0 1 12 0v7l2 2H4zM10 21h4" />
        {!on && <path d="M4 4l16 16" />}
      </svg>
    </button>
  );
}
