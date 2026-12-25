import { useEffect, useState } from "react";

import type { NucleusSwitchController } from "./nucleusSwitch";

/** A number that changes whenever the nucleus menu's state does, so a view derived from it is recomputed. */
export function useNucleusSwitchVersion(controller: NucleusSwitchController): number {
  const [version, setVersion] = useState(0);
  useEffect(() => controller.subscribe(() => setVersion((current) => current + 1)), [controller]);
  return version;
}
