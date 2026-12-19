/** Korean — the reference pack: English and Japanese must have exactly these keys. */
import { common } from "./common";
import { nav } from "./nav";
import { entry } from "./entry";
import { composer } from "./composer";
import { protect } from "./protect";
import { auth } from "./auth";
import { profile } from "./profile";
import { pages } from "./pages";
import { admin } from "./admin";
import { charts } from "./charts";
import { errors } from "./errors";

export const ko = { common, nav, entry, composer, protect, auth, profile, pages, admin, charts, errors };

export type Messages = typeof ko;
