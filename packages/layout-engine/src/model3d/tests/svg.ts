import { formatNumber } from "../../formatNumber";
import type { PageSvgFragment } from "../../index";
import type { Model3DLayout } from "../types";

function escape(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function write(fragment: PageSvgFragment): string {
  if (fragment.kind === "text") return escape(fragment.text);
  const attrs = Object.entries(fragment.attrs).filter(([, v]) => v !== undefined).map(([key, value]) =>
    " " + key + '="' + (typeof value === "number" ? formatNumber(value) : escape(String(value))) + '"').join("");
  const start = "<" + fragment.tag + attrs;
  return fragment.children.length ? start + ">" + fragment.children.map(write).join("") + "</" + fragment.tag + ">"
    : start + "/>";
}

export function modelSvg({ fragments, bounds }: Model3DLayout) {
  const viewBox = [bounds.x - 4, bounds.y - 4, bounds.width + 8, bounds.height + 8].map(formatNumber).join(" ");
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + viewBox + '">\n'
    + fragments.map(write).join("\n") + "\n</svg>\n";
}
