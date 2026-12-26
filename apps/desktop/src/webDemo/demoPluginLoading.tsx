import { useEffect, useState } from "react";
import { WEB_DEMO_PLUGIN_LOADING_EVENT } from "./demoPluginHost";
import "./demoPlugin.css";

/** Says that the built-in plugin is loading, from the start of a first command to its end. Nothing else is shown. */
export function DemoPluginLoading() {
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    const follow = (event: Event) => setLoading((event as CustomEvent<boolean>).detail === true);
    window.addEventListener(WEB_DEMO_PLUGIN_LOADING_EVENT, follow);
    return () => window.removeEventListener(WEB_DEMO_PLUGIN_LOADING_EVENT, follow);
  }, []);
  // The status element is always there, so that a screen reader reads the words when they appear.
  return (
    <div role="status" className="web-demo-plugin-status">
      {loading ? <p className="web-demo-plugin-loading">Loading the NMR predictor… The first time takes a moment.</p> : null}
    </div>
  );
}
