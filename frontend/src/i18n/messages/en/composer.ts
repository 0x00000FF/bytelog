import { plural } from "@/i18n/format";
import type { Messages } from "../ko";

export const composer: Messages["composer"] = {
  visibility: "Visibility",
  noCategory: "No category",
  title: "Title",
  titleOptional: "Title (optional)",
  body: "Body",
  comment: "Comment",
  attachFile: "Attach files",
  removeAttachment: "Remove attachment",
  newFile: "new file",
  droppedFiles: plural("{n} existing attachments will be removed.", "{n} existing attachment will be removed."),
  passwordConfirm: "Confirm password",
  passwordRequired: "Enter a password.",
  passwordTooShort: "The password must be at least 8 characters.",
  passwordMismatch: "The passwords don't match.",
  uploading: "Uploading: {name}",
  saving: "Saving…",
  publish: "Publish",
  postComment: "Comment",
  openFailed: "Couldn't open.",
  schedule: {
    option: "Scheduled",
    at: "Publish at",
    past: "The scheduled time must be in the future.",
  },
  republish: {
    message: "Change the post's date to now?",
    now: "Change to now",
    keep: "Keep the date",
  },
  draft: {
    offer: "Draft · {date}",
    load: "Load",
    discard: "Discard",
    save: "Save draft",
    savedAt: "Draft saved {date}",
    saveFailed: "Couldn't save the draft.",
    loadFailed: "Couldn't load the draft.",
  },
  tag: {
    add: "Add tag",
    remove: "Remove tag {tag}",
    invalid: "‘{tag}’ can't be used as a tag.",
  },
};
