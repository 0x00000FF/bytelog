import type { Messages } from "../ko";

export const errors: Messages["errors"] = {
  // posts and comments
  "entry.visibility_invalid": "Visibility must be public, unlisted, protected or private.",
  "entry.title_required": "Enter a title.",
  "entry.title_too_long": "The title can be at most {0} characters.",
  "entry.body_too_long": "The body can be at most {0} characters.",
  "entry.empty": "Write something, or add an attachment or a reference.",
  "entry.owner_only": "Only the blog owner can write new posts.",
  "entry.edit_forbidden": "Only the author can edit this.",
  "entry.delete_forbidden": "Only the author or an admin can delete this.",
  "reply.visibility": "Comments can only be public or private.",
  "reply.no_category": "Comments can't have a category.",
  "reply.parent_invalid": "The post to comment on is invalid.",
  "reply.parent_missing": "The post you're commenting on doesn't exist.",
  "comment.not_allowed": "This account can't comment right now.",
  "thread.protected": "Comments on a protected post must be encrypted with the post's password.",
  "thread.unprotected": "Comments on an unprotected post can't be encrypted.",
  "thread.replies_must_follow": "When a post's protection changes, all its comments must be saved again with it.",
  "thread.reply_mismatch": "The comments to save don't match this post's comments.",
  "thread.reply_conflict": "The comments changed in the meantime. Try again.",
  "thread.reply_invalid": "A comment to save again is invalid.",
  "thread.too_many_replies": "Too many comments to save at once.",
  "protection.invalid": "The encryption data is invalid.",
  "revision.not_restorable": "This revision can't be restored.",

  // guests
  "guest.disabled": "Guest comments are turned off.",
  "guest.name": "Enter a name of at most {0} characters.",
  "guest.email": "Enter a valid email address.",
  "guest.reply_only": "Guests can only write comments.",
  "guest.visibility": "Guest comments can only be public.",

  // tags and categories
  "tag.invalid": "Invalid tag.",
  "tag.format": "Tags can use letters, digits, '-' and '_', up to {0} characters.",
  "tag.too_many": "At most {0} tags.",
  "category.invalid": "Invalid category.",
  "category.not_found": "That category doesn't exist.",
  "category.name": "Enter a category name of at most {0} characters.",
  "category.name_taken": "A category with this name exists.",
  "category.slug": "Slugs can use letters, digits, '-' and '_', up to {0} characters.",
  "category.slug_underivable": "Can't make a slug from this name. Enter one.",
  "category.slug_taken": "A category with this slug exists.",
  "category.position": "The position must be between {0} and {1}.",

  // attachments
  "file.missing": "Choose a file to upload.",
  "file.too_large": "Files can be at most {0} MiB.",
  "file.too_many": "At most {0} attachments.",
  "file.invalid": "Invalid attachment.",
  "file.not_allowed": "You can only use attachments you uploaded.",

  // references
  "reference.too_many": "At most {0} references.",
  "reference.entry_invalid": "Invalid post address.",
  "reference.label_too_long": "The reference label can be at most {0} characters.",
  "reference.title_required": "Enter a title for the reference.",
  "reference.url_required": "Enter a URL starting with http(s).",
  "reference.url": "The URL must start with http(s).",
  "reference.authors_title_required": "Enter the authors and a title.",
  "reference.date": "Enter the date as YYYY, YYYY-MM or YYYY-MM-DD.",
  "reference.page_start_required": "Enter a start page to give an end page.",
  "reference.doi": "Invalid DOI.",
  "reference.doi_or_url": "Enter a DOI or a URL, not both.",
  "reference.too_long": "A reference field is too long.",
  "reference.kind": "Invalid reference type.",
  "reference.not_allowed": "A referenced post doesn't exist or isn't visible to you.",

  // lists and search
  "author.invalid": "Invalid author.",
  "search.query_too_long": "The search is too long.",
  "page.invalid": "The page must be 1 to {0} and the page size 1 to {1}.",

  // accounts
  "auth.username_format": "Usernames are {0}-{1} letters, digits or '_'.",
  "auth.password_length": "Passwords are {0}-{1} characters.",
  "auth.username_taken": "That username is taken.",
  "auth.registration_closed": "Registration is closed.",
  "auth.wrong_credentials": "Wrong username or password.",
  "auth.too_many_attempts": "Too many failed logins.",
  "auth.unavailable": "Login is unavailable right now. Try again later.",

  // profile
  "profile.name_too_long": "The name can be at most {0} characters.",
  "profile.bio_too_long": "The bio can be at most {0} characters.",
  "profile.avatar_invalid": "The profile picture must be a PNG, JPEG, GIF or WebP image you uploaded.",
  "profile.avatar_too_large": "The profile picture can be at most {0} MiB.",

  // drafts
  "draft.target_invalid": "Invalid draft.",
  "draft.invalid": "Invalid draft.",
  "draft.too_many": "At most {0} drafts.",
  "draft.too_large": "The draft is too large.",

  // admin
  "admin.bulk_ids": "Choose 1 to {0} posts.",
  "sns.unknown_provider": "Unknown SNS.",
  "sns.client_id": "Check the Client ID.",
  "sns.client_secret": "Check the Client Secret.",
  "sns.client_secret_required": "Enter the Client Secret.",

  // requests
  "request.header_missing": "Invalid request.",
  "site.name": "Enter a site name of 1–{0} characters.",
  "site.description": "The site description must be at most {0} characters.",
  "site.url": "The site address must be an http(s) URL.",
  "site.post_policy": "Invalid posting permission.",
  "site.retention": "Retention must be {0}–{1} days.",
  "account.no_password": "This account doesn't use a password.",
  "auth.wrong_password": "Wrong password.",
  "auth.password_same": "Choose a password different from the current one.",
  "auth.2fa_invalid": "The code is not valid.",
  "auth.2fa_no_setup": "Start the two-step verification setup again.",
  "auth.2fa_expired": "That took too long. Log in again.",
  "auth.suspended": "This account is suspended.",
  "admin.self": "You can't do this to your own account.",
  "admin.suspend_admin": "Admins can't be suspended. Remove admin first.",
  "admin.guest": "Not available for guests.",
};
