import type { DetailedHTMLProps, HTMLAttributes } from "react";

/** Custom elements the core renders (lib/plugin-runtime). */
declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "bytelog-plugin": DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement> & {
        "data-plugin"?: string; "data-block"?: string; "data-json"?: string;
      };
    }
  }
}
