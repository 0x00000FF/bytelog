import type { Messages } from "../ko";

export const profile: Messages["profile"] = {
  me: {
    title: "My posts",
    editProfile: "Edit profile",
  },
  drafts: {
    title: "Drafts",
    kinds: {
      new: "New post",
      edit: "Edit",
      reply: "Comment",
      guestbook: "Guestbook",
    },
    untitled: "Untitled",
    delete: "Delete draft",
  },
  user: {
    fallbackTitle: "User",
  },
  form: {
    title: "Profile",
    pickPhoto: "Choose photo",
    removePhoto: "Remove photo",
    name: "Name",
    bio: "Bio",
    view: "View profile",
  },
};
