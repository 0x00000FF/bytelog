import type { Locale } from "../config";
import { en } from "./en";
import { ja } from "./ja";
import { ko, type Messages } from "./ko";

export type { Messages };
export const MESSAGES: Record<Locale, Messages> = { ko, en, ja };
