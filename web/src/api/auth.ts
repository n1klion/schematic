import { ApiError, api } from "./client";

export interface User {
  id: string;
  email: string;
  name: string;
  created_at: string;
}

export const signup = (email: string, name: string, password: string) =>
  api<{ user: User }>("POST", "/api/auth/signup", { email, name, password }).then((r) => r.user);

export const login = (email: string, password: string) =>
  api<{ user: User }>("POST", "/api/auth/login", { email, password }).then((r) => r.user);

export const logout = () => api<void>("POST", "/api/auth/logout");

/** The signed-in user, or null when anonymous. Other failures (server down, 5xx) reject. */
export const me = () =>
  api<{ user: User }>("GET", "/api/auth/me").then(
    (r) => r.user,
    (e: unknown) => {
      if (e instanceof ApiError && e.status === 401) return null;
      throw e;
    },
  );
