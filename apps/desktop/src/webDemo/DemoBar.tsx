import { useEffect, useState } from "react";
import { DemoPluginLoading } from "./demoPluginLoading";
import { webDemoVersionText } from "./text";
import { WEB_DEMO_FIRST_OBJECT_EVENT } from "./useWebDemoHost";

/**
 * The demo's own words, drawn over the empty right end of the menu bar and of the tab row
 * (webDemo.css). It is not part of the app's layout, so nothing in the app moves.
 */
export function DemoBar({ version }: { version: string }) {
  // Shown until the first object is on the page; never again in this visit.
  const [hint, setHint] = useState(true);
  useEffect(() => {
    const hide = () => setHint(false);
    window.addEventListener(WEB_DEMO_FIRST_OBJECT_EVENT, hide);
    return () => window.removeEventListener(WEB_DEMO_FIRST_OBJECT_EVENT, hide);
  }, []);
  return (
    <aside aria-label="Browser demo">
      <div className="web-demo-menu-row">
        <span className="web-demo-version">Browser demo · {webDemoVersionText(version)}</span>
        <a className="web-demo-download" href="/" target="_blank" rel="noopener">Download the app</a>
      </div>
      <div className="web-demo-tab-row">
        {hint ? <span className="web-demo-hint">Paste a SMILES such as CCO, or pick a ring and click the page.</span> : null}
        <span className="web-demo-privacy">Your drawings stay on your computer.</span>
      </div>
      <DemoPluginLoading />
    </aside>
  );
}
