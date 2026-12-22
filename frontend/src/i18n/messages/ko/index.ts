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
import { account } from "./account";
import { users } from "./users";
import { site } from "./site";
import { logins } from "./logins";
import { translate } from "./translate";
import { csp } from "./csp";
import { editor } from "./editor";
import { editorTable } from "./editor-table";
import { editorMath } from "./editor-math";
import { fileCard } from "./file-card";

import { doc } from "./doc";
import { storage } from "./storage";
import { setup } from "./setup";
import { integrations } from "./integrations";
import { langpacks } from "./langpacks";
import { extensions } from "./extensions";
import { editorFeatures } from "./editor-features";

export const ko = { common, nav, entry, composer, protect, auth, profile, pages, admin, charts, errors, account, users, site, logins, translate, csp, editor, editorTable, editorMath, fileCard, doc, storage, setup, integrations, langpacks, extensions, editorFeatures };

export type Messages = typeof ko;
