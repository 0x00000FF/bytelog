import type { BuiltinLocale } from "../packs";
import { en } from "./en";
import { ja } from "./ja";
import { ko, type Messages } from "./ko";

export type { Messages };
/** The built-in packs as shipped; pages use them with the admin's changes (i18n/load.ts). */
export const MESSAGES: Record<BuiltinLocale, Messages> = { ko, en, ja };
