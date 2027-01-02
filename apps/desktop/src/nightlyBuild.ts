import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { NIGHTLY_APP_IDENTIFIER } from "./appUpdates";
import { runningAppVersion } from "./appVersion";
import { desktopPreferences } from "./desktopPreferences";
import { isNativeFilePanelPending } from "./fileDialogGuard";
import { nativePrompt } from "./nativePrompt";
import { isDesktopRuntime } from "./window-manager";

export const NIGHTLY_PRODUCT_NAME = "ChemDraft Nightly";
export const NIGHTLY_FIRST_LAUNCH_TEXT = "This is a nightly build, made automatically from the day's changes. It can be broken. Keep copies of your files, and use the regular ChemDraft for work that matters.";

interface BuildIdentity {
  nightly: boolean;
  productName: string;
  version: string;
  noticeSeen: boolean;
}

export interface NightlyBuildState extends BuildIdentity {
  noticePendingRef: MutableRefObject<boolean>;
  noticeOpenRef: MutableRefObject<boolean>;
}

export function useNightlyBuild(version: string, readyAndIdle: () => boolean): NightlyBuildState {
  const [identity, setIdentity] = useState<BuildIdentity>({
    nightly: false,
    productName: "ChemDraft",
    version,
    noticeSeen: true
  });
  const noticePendingRef = useRef(true);
  const noticeOpenRef = useRef(false);
  const idle = useRef(readyAndIdle);
  idle.current = readyAndIdle;

  useEffect(() => {
    let stopped = false;
    if (!isDesktopRuntime()) {
      noticePendingRef.current = false;
      return undefined;
    }
    void (async () => {
      let app: typeof import("@tauri-apps/api/app");
      try {
        app = await import("@tauri-apps/api/app");
        if (await app.getIdentifier() !== NIGHTLY_APP_IDENTIFIER) {
          noticePendingRef.current = false;
          return;
        }
      } catch (error) {
        console.warn("Could not read the build identity", error);
        noticePendingRef.current = false;
        return;
      }
      // A nightly keeps its name and warning whatever else cannot be read.
      const [runningVersion, noticeSeen] = await Promise.all([
        app.getVersion().catch((error: unknown) => {
          console.warn("Could not read the nightly version", error);
          return runningAppVersion();
        }),
        desktopPreferences().then(preferences => preferences.nightlyNoticeSeen === true, (error: unknown) => {
          console.warn("Could not read the nightly first-launch preference", error);
          return false;
        })
      ]);
      if (stopped) return;
      noticePendingRef.current = !noticeSeen;
      setIdentity({ nightly: true, productName: NIGHTLY_PRODUCT_NAME, version: runningVersion, noticeSeen });
    })();
    return () => { stopped = true; };
  }, []);

  useEffect(() => {
    if (!identity.nightly || identity.noticeSeen) return undefined;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let idleSince: number | undefined;
    const check = () => {
      if (stopped || noticeOpenRef.current) return;
      const now = Date.now();
      if (!idle.current() || isNativeFilePanelPending()) idleSince = undefined;
      else {
        idleSince ??= now;
        if (now - idleSince >= 800) {
          noticeOpenRef.current = true;
          void nativePrompt({
            title: NIGHTLY_PRODUCT_NAME,
            message: NIGHTLY_FIRST_LAUNCH_TEXT,
            kind: "info",
            choices: [{ id: "ok", label: "OK", cancel: true }],
            owner: "document"
          }).then(
            () => desktopPreferences({ nightlyNoticeSeen: true })
              .then(() => undefined, error => console.warn("Could not save the nightly first-launch notice", error)),
            error => console.warn("Could not show the nightly first-launch notice", error))
            .finally(() => {
              noticeOpenRef.current = false;
              noticePendingRef.current = false;
            });
          return;
        }
      }
      timer = setTimeout(check, 200);
    };
    void check();
    return () => { stopped = true; clearTimeout(timer); };
  }, [identity.nightly, identity.noticeSeen]);

  return { ...identity, noticePendingRef, noticeOpenRef };
}
