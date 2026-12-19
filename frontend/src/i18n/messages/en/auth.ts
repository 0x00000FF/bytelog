import type { Messages } from "../ko";

export const auth: Messages["auth"] = {
  username: "Username",
  login: "Log in",
  register: "Sign up",
  retryIn: "You can try again in {min} min {sec} s.",
  twoFactor: {
    code: "Verification code or recovery code",
    verify: "Verify",
    back: "Start over",
  },
  guest: {
    name: "Name",
    email: "Email",
    body: "Comment",
    submit: "Comment",
    failed: "Couldn't post.",
  },
};
