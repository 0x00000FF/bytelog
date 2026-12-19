import { plural } from "@/i18n/format";
import type { Messages } from "../ko";

export const pages: Messages["pages"] = {
  browse: "Browse",
  notFound: {
    title: "Not found",
    home: "Back to home",
  },
  search: {
    results: plural("{n} results", "{n} result"),
  },
  write: {
    heading: "New post",
  },
  register: {
    closed: "Registration is closed.",
  },
  login: {
    externalFailed: "Couldn't log in.",
  },
  category: {
    fallbackTitle: "Category",
    breadcrumb: "Parent categories",
    subcategories: "Subcategories",
  },
  entry: {
    notFound: "Not found",
    replyTitle: "Comment",
    protectedDescription: "Password-protected post",
  },
  edit: {
    post: "Edit post",
    reply: "Edit comment",
    guestbook: "Edit guestbook entry",
  },
  guestbook: {
    title: "Guestbook",
    submit: "Sign",
    secret: "This is a private entry.",
    empty: "No one has signed the guestbook yet.",
    confirmDelete: "Delete this guestbook entry?",
    back: "Guestbook",
  },
  history: {
    title: "History",
    current: "Current",
    restore: "Restore this version",
    restoreConfirm: "Restore revision {n}?",
    restoreFailed: "Couldn't restore.",
    fields: {
      title: "Title",
      visibility: "Visibility",
      category: "Category",
      tags: "Tags",
      files: "Attachments",
    },
  },
};
