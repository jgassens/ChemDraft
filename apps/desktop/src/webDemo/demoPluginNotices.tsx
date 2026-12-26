import { useRef, useState } from "react";
import { webDemoPlugin, webDemoPluginUrl, type WebDemoPluginNotice } from "./demoPluginInfo";

/**
 * The built-in plugin's licenses, in About. The prediction data has its own licenses, apart from the plugin's code, so
 * each file is named with what it covers. A file is read from the site when a visitor asks for it, and shown here: a
 * browser may download a .md file, or one without an ending, instead of opening it.
 *
 * About is a shared file, so this module must not import a style sheet: that would put it in the normal build too.
 * Its style is in demoPlugin.css, which the demo page loads with the demo bar (demoPluginLoading.tsx), About included.
 */
export function DemoPluginNotices() {
  const plugin = webDemoPlugin();
  const [open, setOpen] = useState<{ file: string; text: string }>();
  const newest = useRef(0);
  if (!plugin) return null;

  async function show({ file }: WebDemoPluginNotice) {
    const address = new URL(file, webDemoPluginUrl(plugin!));
    const mine = ++newest.current;
    setOpen({ file, text: "Loading…" });
    let text: string;
    try {
      const response = await fetch(address);
      if (!response.ok) throw new Error(String(response.status));
      text = await response.text();
    } catch {
      text = `This file could not be loaded. Its address is ${address.href}`;
    }
    // Only the newest request may set the text: the file may have been hidden and read again since.
    if (mine === newest.current) setOpen(current => (current?.file === file ? { file, text } : current));
  }

  return (
    <div className="web-demo-plugin-notices">
      <h3>{plugin.name} {plugin.version}, built into this demo</h3>
      <p>The plugin's code and its prediction data have separate licenses.</p>
      <ul className="about-credits">
        {plugin.notices.map(notice => {
          const shown = open?.file === notice.file;
          return <li key={notice.file}>
            <strong>{notice.title}</strong>
            <p>{notice.covers}</p>
            <button type="button" aria-expanded={shown} aria-label={`${shown ? "Hide" : "Read"} the file: ${notice.title}`}
              onClick={() => { if (shown) { newest.current++; setOpen(undefined); } else void show(notice); }}>
              {shown ? "Hide the file" : "Read the file"}
            </button>
            {shown ? <pre tabIndex={0}>{open.text}</pre> : null}
          </li>;
        })}
      </ul>
    </div>
  );
}
