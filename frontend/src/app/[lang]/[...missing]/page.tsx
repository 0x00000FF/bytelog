import { notFound } from "next/navigation";

// Nothing to navigate to instantly: this segment only ever answers 404.
export const instant = false;

/** Every address under a language that no route claims. */
export default function Missing() {
  notFound();
}
